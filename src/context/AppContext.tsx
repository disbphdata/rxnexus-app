import React, { createContext, useContext, useState, useEffect, ReactNode, useRef, useMemo, useCallback } from 'react';
import { toLocalIsoDate, User, Drug, Booking, SystemLog, OwingMedication, DuplicateBookingCase, formatDateToDMY, normalizePatientNamePrefix } from '../types';
import { OperationType, handleDbError, doc, setDoc, insertNewDoc, maxIdSeqOnServer, getDocData, updateDoc, deleteDoc, softDeleteBooking, fetchRows, rowToRecord, maxUpdatedMs, onLocalWrite, type Row, type QueryBuilder } from '../lib/db';
import { loadLocalBookings, saveLocalBookings } from '../lib/bookingStore';
import { supabase, SUPABASE_URL, usernameToEmail, authPassword, ensureAuthAccount, createSideClient } from '../lib/supabase';
import { preparePrescriptionImageForSave, deletePrescriptionFromStorage, isStorageUrl } from '../utils/prescriptionStorage';

interface Alert {
  id: string;
  message: string;
  timestamp: string;
  read: boolean;
  type: 'info' | 'success' | 'warning' | 'error';
  bookingId?: string;
  hn?: string;
  category?: 'owing' | 'borrow' | 'general';
}

interface AppContextType {
  currentUser: User | null;
  /** false until the saved sign-in has been checked with the server */
  authChecked: boolean;
  bookings: Booking[];
  drugs: Drug[];
  users: User[];
  logs: SystemLog[];
  alerts: Alert[];
  owingMeds: OwingMedication[];
  loading: boolean;
  language: 'TH' | 'EN';
  setLanguage: (lang: 'TH' | 'EN') => void;
  setLoading: (l: boolean) => void;
  login: (u: string, p: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => void;
  fetchBookings: () => Promise<void>;
  fetchDrugs: (force?: boolean) => Promise<void>;
  fetchUsers: () => Promise<void>;
  fetchLogs: () => Promise<void>;
  findDuplicateBooking: (hn: string, dateOfUse: string, drugIds: string[], excludeId?: string) => Promise<Booking | null>;
  createBooking: (b: Partial<Booking> & { allowDuplicate?: boolean }) => Promise<{ success: boolean; error?: string; booking?: Booking; duplicateOf?: Booking }>;
  updateBooking: (id: string, b: Partial<Booking>) => Promise<{ success: boolean; error?: string }>;
  deleteBooking: (id: string) => Promise<{ success: boolean; error?: string }>;
  verifyPharmacist: (id: string, phLocation?: string, phName?: string) => Promise<boolean>;
  rejectPharmacistVerification: (id: string, reason: string, note?: string) => Promise<boolean>;
  reverifyPharmacist: (id: string, phLocation?: string, phName?: string) => Promise<boolean>;
  requestCancelBooking: (id: string, reason: string, requestedByName: string) => Promise<{ success: boolean; error?: string }>;
  approveCancelBooking: (id: string) => Promise<{ success: boolean; error?: string }>;
  rejectCancelBooking: (id: string, reviewNote?: string) => Promise<{ success: boolean; error?: string }>;
  stockReverifyOrder: (id: string, approved: boolean, notes?: string, rejectionReason?: string) => Promise<{ success: boolean; error?: string }>;
  markBorrowedMedReturned: (bookingId: string, borrowedIndex: number, returnBookingId?: string) => Promise<void>;
  verifyClerk: (id: string, operatorName?: string, notes?: string) => Promise<boolean>;
  createDrug: (d: Partial<Drug>) => Promise<{ success: boolean; error?: string }>;
  updateDrug: (id: string, d: Partial<Drug>) => Promise<{ success: boolean; error?: string }>;
  deleteDrug: (id: string) => Promise<{ success: boolean; error?: string }>;
  requestDeleteDrug: (id: string, reason: string) => Promise<{ success: boolean; error?: string }>;
  rejectDeleteDrug: (id: string) => Promise<{ success: boolean; error?: string }>;
  requestEditDrug: (id: string, d: Partial<Drug>) => Promise<{ success: boolean; error?: string }>;
  approveEditDrug: (id: string) => Promise<{ success: boolean; error?: string }>;
  rejectEditDrug: (id: string) => Promise<{ success: boolean; error?: string }>;
  createUser: (usr: Partial<User> & { password?: string }) => Promise<{ success: boolean; error?: string }>;
  registerUser: (usr: Partial<User> & { password?: string }) => Promise<{ success: boolean; error?: string }>;
  updateUser: (id: string, usr: Partial<User> & { password?: string }) => Promise<{ success: boolean; error?: string }>;
  deleteUser: (id: string) => Promise<{ success: boolean; error?: string }>;
  reportOwingMed: (booking: Booking, drugIds?: string[]) => Promise<{ success: boolean; error?: string }>;
  updatePreparedStatus: (owingId: string, drugId: string, received: boolean) => Promise<void>;
  toggleOwingResolved: (owingId: string, resolved: boolean) => Promise<void>;
  toggleMedicineOwing: (booking: Booking, targetMed: any, makeOwing: boolean) => Promise<void>;
  clearAlerts: () => void;
  spawnAlert: (message: string, type?: 'info' | 'success' | 'warning' | 'error', bookingId?: string, hn?: string, category?: 'owing' | 'borrow' | 'general') => void;
  selectedPharmacyLocation: string;
  setSelectedPharmacyLocation: (loc: string) => void;
  soundEnabled: boolean;
  setSoundEnabled: (v: boolean) => void;
  adminDuplicateCases: DuplicateBookingCase[];
  addAdminDuplicateCases: (cases: DuplicateBookingCase[]) => void;
  resolveAdminDuplicateCase: (caseId: string, action: 'discard' | 'import_new') => Promise<{ success: boolean; error?: string }>;
  clearAdminDuplicateCases: () => void;
  importBookingsFromExcel: (items: Array<Omit<Booking, 'id' | 'createdAt'>>) => Promise<{ success: boolean; importedCount: number; error?: string }>;
  purgeExcelImportedBookings: () => Promise<{ success: boolean; deletedCount: number; error?: string }>;
  /** First dateOfUse (YYYY-MM-DD) that is always kept in sync. Older bookings load on demand. */
  bookingsLiveCutoff: string;
  /** Load older bookings whose dateOfUse falls in [start, end] (YYYY-MM-DD), by whole months. */
  ensureBookingsRange: (start: string, end: string) => void;
  /** Load every booking (expensive: reads the whole collection once). For admin maintenance only. */
  loadAllBookings: () => void;
  /** True once full historical bookings (> BOOKINGS_LIVE_DAYS) have been loaded via loadAllBookings. */
  allBookingsLoaded: boolean;
  /** Start reading all users or recent logs (Admin pages). Returns a function that stops it. */
  subscribeAdminFeed: (kind: 'users' | 'logs') => () => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used inside AppProvider');
  return context;
};

/** Keep all users / recent logs loaded while the calling component is on screen (Admin only). */
export const useAdminFeed = (...kinds: Array<'users' | 'logs'>) => {
  const { subscribeAdminFeed } = useApp();
  const key = kinds.join(',');
  useEffect(() => {
    const stops = kinds.map((k) => subscribeAdminFeed(k));
    return () => stops.forEach((stop) => stop());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, subscribeAdminFeed]);
};

// Max number of recent system logs the Admin dashboard keeps in sync.
const LOGS_LISTEN_LIMIT = 100;
// Bookings with dateOfUse within this many days back (and all future ones) stay in sync.
// Older bookings are only read when the calendar, a report, or a search needs them.
const BOOKINGS_LIVE_DAYS = 90;
// Re-ask for changes this far before the last one seen, to be safe against clock edges.
const BOOKINGS_SYNC_MARGIN_MS = 2 * 60 * 1000;
// Local booking copies are kept per Supabase project.
const bookingsStoreScope = `supabase:${SUPABASE_URL}`;

// Drugs catalog is kept in localStorage with the newest drug `updated_at` it has seen; a device
// then fetches only drugs changed since its copy (plus the id list, to drop deleted drugs).
const DRUGS_CACHE_KEY = 'rxnexus_drugs_cache_sb_v1';
const DRUGS_SYNC_MARGIN_MS = 2 * 60 * 1000;

interface DrugsCache {
  items: Drug[];
  syncMs: number;
}

const readDrugsCache = (): DrugsCache | null => {
  try {
    const raw = localStorage.getItem(DRUGS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DrugsCache>;
    if (!Array.isArray(parsed?.items)) return null;
    return {
      items: parsed.items,
      syncMs: typeof parsed.syncMs === 'number' ? parsed.syncMs : 0,
    };
  } catch {
    return null;
  }
};

const writeDrugsCache = (cache: DrugsCache) => {
  try {
    // Copies from the Firestore era are no longer used.
    ['rxnexus_drugs_cache_v1', 'rxnexus_drugs_cache_v2', 'rxnexus_drugs_cache_v3'].forEach((k) => localStorage.removeItem(k));
    localStorage.setItem(DRUGS_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota errors
  }
};

const toYMD = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const computeBookingsCutoff = () => {
  const d = new Date();
  d.setDate(d.getDate() - BOOKINGS_LIVE_DAYS);
  return toYMD(d);
};

export const AppProvider = ({ children }: { children: ReactNode }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    const saved = localStorage.getItem('rxnexus_user');
    return saved ? JSON.parse(saved) : null;
  });
  // Live (last BOOKINGS_LIVE_DAYS days + future) bookings, plus older ones loaded on demand.
  const [liveBookings, setBookings] = useState<Booking[]>([]);
  const [olderBookingGroups, setOlderBookingGroups] = useState<Record<string, Booking[]>>({});
  const [bookingsLiveCutoff] = useState<string>(computeBookingsCutoff);
  const [allBookingsLoaded, setAllBookingsLoaded] = useState(false);
  const olderListenersRef = useRef<Map<string, () => void>>(new Map());
  const liveBookingMapRef = useRef<Map<string, Booking>>(new Map());
  const bookings = useMemo(() => {
    const groups = Object.values(olderBookingGroups);
    if (groups.length === 0) return liveBookings.filter((b) => !b.deleted);
    const byId = new Map<string, Booking>();
    (groups as Booking[][]).forEach((g) => g.forEach((b) => byId.set(b.id, b)));
    liveBookings.forEach((b) => byId.set(b.id, b)); // live data wins
    const merged = Array.from(byId.values()).filter((b) => !b.deleted);
    merged.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return merged;
  }, [liveBookings, olderBookingGroups]);
  const [drugs, setDrugs] = useState<Drug[]>([]);
  // All users (only while an admin page needs them) or, otherwise, just users awaiting approval.
  const [allUsers, setAllUsers] = useState<User[] | null>(null);
  const [pendingUsers, setPendingUsers] = useState<User[]>([]);
  const users = allUsers ?? pendingUsers;
  const [logs, setLogs] = useState<SystemLog[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [owingMeds, setOwingMeds] = useState<OwingMedication[]>([]);
  const [loading, setLoading] = useState(false);
  const [language, setLanguageState] = useState<'TH' | 'EN'>(() => {
    const saved = localStorage.getItem('rxnexus_lang');
    return (saved as 'TH' | 'EN') || 'TH';
  });
  const setLanguage = (lang: 'TH' | 'EN') => {
    setLanguageState(lang);
    localStorage.setItem('rxnexus_lang', lang);
  };
  const [selectedPharmacyLocation, setSelectedPharmacyLocation] = useState<string>('All');
  const [adminDuplicateCases, setAdminDuplicateCases] = useState<DuplicateBookingCase[]>(() => {
    try {
      const saved = localStorage.getItem('rxnexus_admin_duplicate_cases');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('rxnexus_admin_duplicate_cases', JSON.stringify(adminDuplicateCases));
    } catch {
      // Ignore storage quota errors
    }
  }, [adminDuplicateCases]);
  const prevVerificationStatusRef = useRef<Record<string, string>>({});
  const prevClerkStatusRef = useRef<Record<string, string>>({});
  const prevRolloverTimeRef = useRef<Record<string, string>>({});
  const prevRejectionStatusRef = useRef<Record<string, string>>({});
  const prevCancelRequestRef = useRef<Record<string, boolean>>({});
  const prevCancelApprovedRef = useRef<Record<string, boolean>>({});
  const prevReverifyRequestRef = useRef<Record<string, string>>({});
  const prevStockVerifyStatusRef = useRef<Record<string, string>>({});
  const prevHoldStatusRef = useRef<Record<string, boolean>>({});
  const prevDrugEditRequestRef = useRef<Record<string, string>>({});
  const prevOwingUnresolvedRef = useRef<Record<string, number>>({});

  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem('sound_enabled');
    return saved !== 'false'; // default true
  });
  const handleSetSoundEnabled = (val: boolean) => {
    setSoundEnabled(val);
    localStorage.setItem('sound_enabled', String(val));
  };

  const playChimeAndVibrate = () => {
    try {
      // Play a dual-tone hospital chime
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const playTone = (freq: number, startTime: number, duration: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.setValueAtTime(freq, startTime);
        gain.gain.setValueAtTime(0.08, startTime);
        gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(startTime);
        osc.stop(startTime + duration);
      };
      playTone(880, ctx.currentTime, 0.15); // A5
      playTone(1320, ctx.currentTime + 0.1, 0.35); // E6
    } catch (e) {
      console.warn("Chime failed", e);
    }
  };

  // Trigger system alert sound or local alerts on content updates
  const spawnAlert = (
    message: string,
    type: 'info' | 'success' | 'warning' | 'error' = 'info',
    bookingId?: string,
    hn?: string,
    category: 'owing' | 'borrow' | 'general' = 'general'
  ) => {
    const newAlert: Alert = {
      id: 'alert-' + Date.now() + Math.random().toString(36).substr(2, 4),
      message,
      timestamp: new Date().toLocaleTimeString(),
      read: false,
      type,
      bookingId,
      hn,
      category
    };
    setAlerts((prev) => [newAlert, ...prev].slice(0, 50)); // keep last 50

    // Play chime sound if enabled
    const isSound = localStorage.getItem('sound_enabled') !== 'false';
    if (isSound) {
      playChimeAndVibrate();
    }
  };

  const clearAlerts = () => setAlerts([]);

  const drugsFetchInFlightRef = useRef<Promise<void> | null>(null);

  const updateDrugsStateAndCache = useCallback((updater: (prev: Drug[]) => Drug[]) => {
    setDrugs((prev) => {
      const next = updater(prev);
      const cached = readDrugsCache();
      writeDrugsCache({ items: next, syncMs: cached?.syncMs ?? 0 });
      return next;
    });
  }, []);

  // Empty dummy fetch functions for backward compatibility without breaking existing caller interfaces
  const fetchBookings = async () => {};
  const fetchUsers = async () => {};
  const fetchLogs = async () => {};

  // ---- Supabase sign-in session ----
  const [sessionUid, setSessionUid] = useState<string | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  useEffect(() => {
    let alive = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!alive) return;
      setSessionUid(data.session?.user?.id ?? null);
      setAuthChecked(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setSessionUid(session?.user?.id ?? null);
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  // A login saved before the move to Supabase, or a session that ended, must sign in again.
  useEffect(() => {
    if (!authChecked) return;
    if (currentUser && !sessionUid) {
      setCurrentUser(null);
      localStorage.removeItem('rxnexus_user');
    }
  }, [authChecked, sessionUid, currentUser?.id]);

  // Keep this user's own profile (name, roles, approval) current.
  useEffect(() => {
    if (!authChecked || !sessionUid || !currentUser) return;
    let alive = true;
    supabase
      .from('app_users')
      .select('id, data, updated_at')
      .eq('auth_uid', sessionUid)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!alive || error) return;
        if (!data || (data as any).data?.approved === false) {
          void supabase.auth.signOut();
          return;
        }
        const fresh = { ...((data as any).data || {}), id: (data as any).id } as User;
        delete (fresh as any).updatedAt;
        delete (fresh as any).password;
        setCurrentUser(fresh);
        localStorage.setItem('rxnexus_user', JSON.stringify(fresh));
      });
    return () => {
      alive = false;
    };
  }, [authChecked, sessionUid]);

  const dataReady = authChecked && !!sessionUid && !!currentUser;

  /** Read drugs: the whole catalog ('full') or only drugs changed since the saved copy ('delta'). */
  const syncDrugs = useCallback(async (mode: 'full' | 'delta') => {
    if (drugsFetchInFlightRef.current) return drugsFetchInFlightRef.current;
    const req = (async () => {
      try {
        const cached = readDrugsCache();
        const useDelta = mode === 'delta' && !!cached && cached.syncMs > 0;
        const byId = new Map<string, Drug>();
        let rows: Row[];
        if (useDelta) {
          cached!.items.forEach((d) => byId.set(d.id, d));
          const since = new Date(Math.max(0, cached!.syncMs - DRUGS_SYNC_MARGIN_MS)).toISOString();
          rows = await fetchRows('drugs', (q) => q.gt('updated_at', since));
          // Drop drugs deleted since (ids only: a few KB).
          const ids = new Set((await fetchRows('drugs', (q) => q, 'id')).map((r) => r.id));
          Array.from(byId.keys()).forEach((id) => {
            if (!ids.has(id)) byId.delete(id);
          });
        } else {
          rows = await fetchRows('drugs');
        }
        rows.forEach((r) => byId.set(r.id, rowToRecord<Drug>(r)));
        const syncMs = maxUpdatedMs(rows, useDelta ? cached!.syncMs : 0);
        const list = Array.from(byId.values());
        setDrugs(list);
        writeDrugsCache({ items: list, syncMs });
      } catch (error) {
        console.error('[Drugs] Failed to fetch catalog:', error);
      } finally {
        drugsFetchInFlightRef.current = null;
      }
    })();
    drugsFetchInFlightRef.current = req;
    return req;
  }, []);

  /** force = the Refresh button: re-read the whole catalog. Otherwise read only changes. */
  const fetchDrugs = useCallback(async (force = false) => {
    if (!currentUser) return;
    const cached = readDrugsCache();
    if (cached && !force) setDrugs(cached.items);
    return syncDrugs(force || !cached ? 'full' : 'delta');
  }, [currentUser?.id, syncDrugs]);

  /** Apply one changed drug (from realtime or this device's own write). */
  const applyDrugChange = useCallback((id: string, row: Row | null) => {
    setDrugs((prev) => {
      const next = row ? [...prev.filter((x) => x.id !== id), rowToRecord<Drug>(row)] : prev.filter((x) => x.id !== id);
      const cached = readDrugsCache();
      const syncMs = row ? maxUpdatedMs([row], cached?.syncMs ?? 0) : cached?.syncMs ?? 0;
      writeDrugsCache({ items: next, syncMs });
      return next;
    });
  }, []);

  // Live data: load what is needed, then follow changes through Supabase Realtime.
  useEffect(() => {
    if (!dataReady || !currentUser) return;
    // 1. Bookings: show the copy saved on this device at once, then fetch only bookings changed
    //    since the last change this device saw. A new device reads the live window
    //    (BOOKINGS_LIVE_DAYS back + future) once.
    let bookingsCancelled = false;
    let initialDone = false;
    let hiddenSince = 0;
    let lastSyncMs = 0;
    const liveMap = liveBookingMapRef.current;
    liveMap.clear();

    const handleBookingChange = (b: Booking, changeType: 'added' | 'modified') => {

      // Track and trigger Date Rollover alerts dynamically
      const currentRolloverTime = b.rolloverStatus?.rolledOverAt || '';
      const prevRolloverTime = prevRolloverTimeRef.current[b.id] || '';
      prevRolloverTimeRef.current[b.id] = currentRolloverTime;

      if (currentRolloverTime && currentRolloverTime !== prevRolloverTime) {
        const rolledSecs = new Date(currentRolloverTime).getTime();
        const diffMs = Math.abs(Date.now() - rolledSecs);
        if (diffMs < 60000) {
          const isPharmacist = currentUser?.role === 'Pharmacist' || currentUser?.roles?.includes('Pharmacist');
          const isClerk = currentUser?.role === 'Pharmacy Stock Clerk' || currentUser?.roles?.includes('Pharmacy Stock Clerk');
          const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
          
          const langPref = localStorage.getItem('rxnexus_lang') || 'TH';
          const isThai = langPref === 'TH';

          const medsSummary = (b.medications || []).map(m => `${m.drugName} x${m.quantity}`).join(', ');
          const origDateStr = formatDateToDMY(b.rolloverStatus?.originalDateOfUse || (b.rolloverStatus as any)?.originalDate || '');
          const newDateStr = formatDateToDMY(b.dateOfUse);

          if (isPharmacist || isAdmin) {
            const alertMsg = isThai
              ? `⚠️ เลื่อนวันให้ยา (Rollover): ${b.patientName} (HN: ${b.hn}) จาก ${origDateStr} ➡️ ${newDateStr} | ยา: ${medsSummary} | เหตุผล: ${b.rolloverStatus?.reason || '-'} | ผู้แจ้ง: ${b.rolloverStatus?.notifyingNurse || '-'}`
              : `⚠️ Date Rollover: ${b.patientName} (HN: ${b.hn}) ${origDateStr} -> ${newDateStr} | Meds: ${medsSummary} | Reason: ${b.rolloverStatus?.reason || 'n/a'} | By: ${b.rolloverStatus?.notifyingNurse || 'n/a'}`;
            spawnAlert(alertMsg, 'info', b.id, b.hn);
          } else if (isClerk) {
            const alertMsg = isThai
              ? `⚠️ แจ้งเตือนคลังยา - เลื่อนวันใช้ยา (Rollover): ${b.patientName} (HN: ${b.hn}) จาก ${origDateStr} ➡️ ${newDateStr} | รายการยา: ${medsSummary} | เหตุผล: ${b.rolloverStatus?.reason || '-'} (${b.rolloverStatus?.notifyingNurse || '-'})`
              : `⚠️ Stock Alert - Queue Rollover: ${b.patientName} (HN: ${b.hn}) moved ${origDateStr} -> ${newDateStr} | Meds: ${medsSummary} | Reason: ${b.rolloverStatus?.reason || 'n/a'}`;
            spawnAlert(alertMsg, 'info', b.id, b.hn);
          }
        }
      }

      if (changeType === 'added') {
        const currentStatus = b.pharmacistVerification?.status || 'Pending';
        prevVerificationStatusRef.current[b.id] = currentStatus;

        const currentClerkStatus = b.clerkVerification?.status || 'Pending';
        prevClerkStatusRef.current[b.id] = currentClerkStatus;

        prevHoldStatusRef.current[b.id] = !!b.holdStatus?.isHeld;
        prevCancelRequestRef.current[b.id] = b.cancelStatus?.isRequested === true;
        prevCancelApprovedRef.current[b.id] = b.cancelStatus?.approved === true;
        prevReverifyRequestRef.current[b.id] = b.pharmacistVerification?.resubmittedAt || '';
        prevStockVerifyStatusRef.current[b.id] = b.stockVerification?.status || 'Pending';

        const createdSecs = new Date(b.createdAt).getTime();
        // 60-second absolute skew tolerance to guarantee real-time alerts show up
        const diffMs = Math.abs(Date.now() - createdSecs);
        if (diffMs < 60000) {
          // Alert Pharmacist, Pharmacist Assistant, Pharmacy Stock Clerk, and Admin on new booking
          const isPharmacist = currentUser?.role === 'Pharmacist' || currentUser?.roles?.includes('Pharmacist');
          const isAssistant = currentUser?.role === 'Pharmacist Assistant' || currentUser?.roles?.includes('Pharmacist Assistant');
          const isClerk = currentUser?.role === 'Pharmacy Stock Clerk' || currentUser?.roles?.includes('Pharmacy Stock Clerk');
          const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
          
          if (isPharmacist || isAssistant || isClerk || isAdmin) {
            const langPref = localStorage.getItem('rxnexus_lang') || 'TH';
            const isThai = langPref === 'TH';
            const medsSummary = (b.medications || []).map(m => `${m.drugName} x${m.quantity}`).join(', ');
            const alertMsg = isThai
              ? `🔔 มีการจองยาใหม่เข้ามา: ${b.patientName} (HN: ${b.hn}) ใช้ยาวันที่ ${formatDateToDMY(b.dateOfUse)}${b.pharmacyLocation ? ` [${b.pharmacyLocation}]` : ''} | ยา: ${medsSummary}`
              : `🔔 New booking: ${b.patientName} (HN: ${b.hn}) for ${formatDateToDMY(b.dateOfUse)}${b.pharmacyLocation ? ` [${b.pharmacyLocation}]` : ''} | Meds: ${medsSummary}`;
            
            spawnAlert(alertMsg, 'info', b.id, b.hn);
          }
        }
        
        // Check for recently verified by pharmacist (for stock clerk offline sync)
        if (currentStatus === 'Verified' && b.pharmacistVerification?.verifiedAt) {
          const verifiedSecs = new Date(b.pharmacistVerification.verifiedAt).getTime();
          const diffMsVerified = Math.abs(Date.now() - verifiedSecs);
          
          if (diffMsVerified < 60000) {
            const isClerk = currentUser?.role === 'Pharmacy Stock Clerk' || currentUser?.roles?.includes('Pharmacy Stock Clerk');
            const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
            if (isClerk || isAdmin) {
              const langPref = localStorage.getItem('rxnexus_lang') || 'TH';
              const isThai = langPref === 'TH';
              const alertMsg = isThai
                ? `✅ ห้องยาตรวจสอบรายการเรียบร้อย: มีการตรวจสอบรายการยาจองของคนไข้ HN: ${b.hn} (${b.patientName}) เรียบร้อยแล้ว ให้ดำเนินการต่อได้`
                : `Pharmacist verified booking: Patient HN: ${b.hn} (${b.patientName}) verified successfully. Please proceed with stock preparation.`;
              
              spawnAlert(alertMsg, 'success', b.id, b.hn);
            }
          }
        }

        // Check for recently verified by clerk (for nurse/doctor offline sync)
        if (currentClerkStatus === 'Ready-to-use' && b.clerkVerification?.verifiedAt) {
          const verifiedSecs = new Date(b.clerkVerification.verifiedAt).getTime();
          const diffMsVerified = Math.abs(Date.now() - verifiedSecs);
          
          if (diffMsVerified < 60000) {
            const isNurse = currentUser?.role === 'Nurse' || currentUser?.roles?.includes('Nurse');
            const isDoctor = currentUser?.role === 'Doctor' || currentUser?.roles?.includes('Doctor');
            const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
            if (isNurse || isDoctor || isAdmin) {
              const langPref = localStorage.getItem('rxnexus_lang') || 'TH';
              const isThai = langPref === 'TH';
              const alertMsg = isThai
                ? `📦 คลังยาเตรียมเวชภัณฑ์เสร็จสิ้น: ของคนไข้ HN: ${b.hn} (${b.patientName}) พร้อมนำไปใช้งานแล้ว`
                : `Warehouse completed preparation: Patient HN: ${b.hn} (${b.patientName}) stock is ready. Please proceed with administration.`;
              
              spawnAlert(alertMsg, 'success', b.id, b.hn);
            }
          }
        }
      }
      if (changeType === 'modified') {
        const prevStatus = prevVerificationStatusRef.current[b.id];
        const currentStatus = b.pharmacistVerification?.status || 'Pending';
        prevVerificationStatusRef.current[b.id] = currentStatus;

        const prevClerkStatus = prevClerkStatusRef.current[b.id];
        const currentClerkStatus = b.clerkVerification?.status || 'Pending';
        prevClerkStatusRef.current[b.id] = currentClerkStatus;

        const langPref = localStorage.getItem('rxnexus_lang') || 'TH';
        const isThai = langPref === 'TH';

        // 1. Alert for Pharmacist Verification Rejected
        if (prevStatus !== 'Rejected' && currentStatus === 'Rejected') {
          const isCreator = currentUser?.name === b.staff?.creatorName || currentUser?.id === b.staff?.creatorId;
          const isNurseOrDoctor = currentUser?.role === 'Nurse' || currentUser?.role === 'Doctor' || currentUser?.role === 'Admin';
          
          if (isCreator || isNurseOrDoctor) {
            const reasonText = b.pharmacistVerification?.rejectionReason || (isThai ? 'ข้อมูลยาไม่ถูกต้อง' : 'Invalid data');
            const noteText = b.pharmacistVerification?.rejectionNote ? ` (${b.pharmacistVerification.rejectionNote})` : '';
            const alertMsg = isThai
              ? `❌ รายการจองยาไม่ผ่านการ Verify: ใบจอง ${b.id} (HN: ${b.hn} - ${b.patientName}) เหตุผล: ${reasonText}${noteText} โดย ${b.pharmacistVerification?.rejectedBy || 'เภสัชกร'} - คลิกเพื่อแก้ไขและส่งจองใหม่`
              : `❌ Verification Not Approved: Order ${b.id} (HN: ${b.hn} - ${b.patientName}) was rejected! Reason: ${reasonText}${noteText}. Click to edit and re-book.`;
            
            spawnAlert(alertMsg, 'info', b.id, b.hn);
          }
        }

        // 2. Alert for Resubmission after rejection (Re-verify requested)
        const currentResubmitTime = b.pharmacistVerification?.resubmittedAt || '';
        const prevResubmitTime = prevReverifyRequestRef.current[b.id] || '';
        prevReverifyRequestRef.current[b.id] = currentResubmitTime;

        if (currentResubmitTime && currentResubmitTime !== prevResubmitTime && b.pharmacistVerification?.reverifyRequested) {
          const isPharmacist = currentUser?.role === 'Pharmacist' || currentUser?.roles?.includes('Pharmacist');
          const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
          if (isPharmacist || isAdmin) {
            const alertMsg = isThai
              ? `🔔 ผู้ใช้แก้ไขรายการจองยาแล้ว (HN: ${b.hn} - ${b.patientName}): ข้อมูลกลับมาที่แดชบอร์ด รอกด Re-verify ทบทวนรายการใหม่`
              : `🔔 Re-submitted Order (HN: ${b.hn} - ${b.patientName}): Updated on dashboard, pending Pharmacist Re-verify.`;
            spawnAlert(alertMsg, 'info', b.id, b.hn);
          }
        }

        const medsSummary = (b.medications || []).map(m => `${m.drugName} x${m.quantity}`).join(', ');

        // 2.5 Alert for Hold Status Activated (Notify Stock Clerk, Pharmacist, Admin)
        const prevHeld = prevHoldStatusRef.current[b.id] || false;
        const currHeld = b.holdStatus?.isHeld === true;
        prevHoldStatusRef.current[b.id] = currHeld;

        if (!prevHeld && currHeld) {
          const isClerk = currentUser?.role === 'Pharmacy Stock Clerk' || currentUser?.roles?.includes('Pharmacy Stock Clerk');
          const isPharmacist = currentUser?.role === 'Pharmacist' || currentUser?.roles?.includes('Pharmacist');
          const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
          if (isClerk || isPharmacist || isAdmin) {
            const nurseLabel = b.holdStatus?.notifyingNurse || (b.holdStatus as any)?.notifiedNurse || '-';
            const alertMsg = isThai
              ? `⏸️ แจ้งเตือน Hold ยา: ${b.patientName} (HN: ${b.hn}) | ยา: ${medsSummary} | เหตุผล: ${b.holdStatus?.reason || '-'} | ผู้แจ้ง: ${nurseLabel}`
              : `⏸️ Medication HELD: ${b.patientName} (HN: ${b.hn}) | Meds: ${medsSummary} | Reason: ${b.holdStatus?.reason || 'n/a'} | By: ${nurseLabel}`;
            spawnAlert(alertMsg, 'info', b.id, b.hn);
          }
        }

        // 3. Alert for Cancel Request (Notify Pharmacist, Admin, AND Pharmacy Stock Clerk)
        const isCancelReq = b.cancelStatus?.isRequested === true;
        const prevCancelReq = prevCancelRequestRef.current[b.id] || false;
        prevCancelRequestRef.current[b.id] = isCancelReq;

        if (isCancelReq && !prevCancelReq) {
          const isPharmacist = currentUser?.role === 'Pharmacist' || currentUser?.roles?.includes('Pharmacist');
          const isClerk = currentUser?.role === 'Pharmacy Stock Clerk' || currentUser?.roles?.includes('Pharmacy Stock Clerk');
          const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
          if (isPharmacist || isClerk || isAdmin) {
            const alertMsg = isThai
              ? `🚫 มีคำขอยกเลิกจองยา: ${b.patientName} (HN: ${b.hn}) | ยา: ${medsSummary} | เหตุผล: ${b.cancelStatus?.reason || 'ไม่ระบุ'} | ผู้ขอยกเลิก: ${b.cancelStatus?.requestedByName || 'Staff'}`
              : `🚫 Cancellation Requested: ${b.patientName} (HN: ${b.hn}) | Meds: ${medsSummary} | Reason: ${b.cancelStatus?.reason || 'n/a'} | By: ${b.cancelStatus?.requestedByName || 'Staff'}`;
            spawnAlert(alertMsg, 'info', b.id, b.hn);
          }
        }

        // 4. Alert for Cancel Approved (Notify all relevant roles including Stock Clerk with patient, HN, meds)
        const isCancelApproved = b.cancelStatus?.approved === true;
        const prevCancelAppr = prevCancelApprovedRef.current[b.id] || false;
        prevCancelApprovedRef.current[b.id] = isCancelApproved;

        if (isCancelApproved && !prevCancelAppr) {
          const alertMsg = isThai
            ? `🔴 อนุมัติยกเลิกจองยาแล้ว: ${b.patientName} (HN: ${b.hn}) | ยา: ${medsSummary} | เหตุผล: ${b.cancelStatus?.reason || '-'} | ผู้ยกเลิก: ${b.cancelStatus?.requestedByName || '-'} (อนุมัติโดย ${b.cancelStatus?.reviewedBy || 'Admin'})`
            : `🔴 Order Cancelled: ${b.patientName} (HN: ${b.hn}) | Meds: ${medsSummary} | Reason: ${b.cancelStatus?.reason || '-'} | Approved by ${b.cancelStatus?.reviewedBy || 'Admin'}.`;
          spawnAlert(alertMsg, 'info', b.id, b.hn);
        }

        // 5. Alert for Stock Re-verification
        const currentStockStatus = b.stockVerification?.status || 'Pending';
        const prevStockStatus = prevStockVerifyStatusRef.current[b.id] || 'Pending';
        prevStockVerifyStatusRef.current[b.id] = currentStockStatus;

        if (prevStockStatus !== 'Verified' && currentStockStatus === 'Verified') {
          const isNurse = currentUser?.role === 'Nurse' || currentUser?.roles?.includes('Nurse');
          const isDoctor = currentUser?.role === 'Doctor' || currentUser?.roles?.includes('Doctor');
          const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
          const isPharmacist = currentUser?.role === 'Pharmacist' || currentUser?.roles?.includes('Pharmacist');
          if (isNurse || isDoctor || isAdmin || isPharmacist) {
            const alertMsg = isThai
              ? `📦 ฝ่ายคลังยาทวนสอบ Order Verify เรียบร้อย: รายการจองยาคนไข้ HN: ${b.hn} (${b.patientName}) ได้รับการ Re-verify จากคลังยาแล้ว`
              : `📦 Stock Re-verify Complete: Order for HN: ${b.hn} (${b.patientName}) has been re-verified by stock department.`;
            spawnAlert(alertMsg, 'success', b.id, b.hn);
          }
        }

        if (prevStatus !== 'Verified' && currentStatus === 'Verified') {
          // Only alert if the logged-in user is a Pharmacy Stock Clerk or Admin
          const isClerk = currentUser?.role === 'Pharmacy Stock Clerk' || currentUser?.roles?.includes('Pharmacy Stock Clerk');
          const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
          if (isClerk || isAdmin) {
            const alertMsg = isThai
              ? `✅ ห้องยาตรวจสอบรายการเรียบร้อย: มีการตรวจสอบรายการยาจองของคนไข้ HN: ${b.hn} (${b.patientName}) เรียบร้อยแล้ว ให้ดำเนินการต่อได้`
              : `Pharmacist verified booking: Patient HN: ${b.hn} (${b.patientName}) verified successfully. Please proceed with stock preparation.`;
            
            spawnAlert(alertMsg, 'success', b.id, b.hn);
          }
        }

        if (prevClerkStatus !== 'Ready-to-use' && currentClerkStatus === 'Ready-to-use') {
          // Only alert if logged-in user is Nurse, Doctor, or Admin
          const isNurse = currentUser?.role === 'Nurse' || currentUser?.roles?.includes('Nurse');
          const isDoctor = currentUser?.role === 'Doctor' || currentUser?.roles?.includes('Doctor');
          const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
          if (isNurse || isDoctor || isAdmin) {
            const alertMsg = isThai
              ? `📦 คลังยาเตรียมเวชภัณฑ์เสร็จสิ้น: ของคนไข้ HN: ${b.hn} (${b.patientName}) พร้อมนำไปใช้งานแล้ว`
              : `Warehouse completed preparation: Patient HN: ${b.hn} (${b.patientName}) stock is ready. Please proceed with administration.`;
            
            spawnAlert(alertMsg, 'success', b.id, b.hn);
          }
        }
      }
    };

    const seedBookingRefs = (b: Booking) => {
      prevVerificationStatusRef.current[b.id] = b.pharmacistVerification?.status || 'Pending';
      prevClerkStatusRef.current[b.id] = b.clerkVerification?.status || 'Pending';
      prevHoldStatusRef.current[b.id] = !!b.holdStatus?.isHeld;
      prevCancelRequestRef.current[b.id] = b.cancelStatus?.isRequested === true;
      prevCancelApprovedRef.current[b.id] = b.cancelStatus?.approved === true;
      prevReverifyRequestRef.current[b.id] = b.pharmacistVerification?.resubmittedAt || '';
      prevStockVerifyStatusRef.current[b.id] = b.stockVerification?.status || 'Pending';
      prevRolloverTimeRef.current[b.id] = b.rolloverStatus?.rolledOverAt || '';
    };

    const publishBookings = () => {
      if (bookingsCancelled) return;
      // Deleted bookings stay in this list so they also hide older copies; the merged
      // `bookings` value filters them out.
      const list: Booking[] = Array.from(liveMap.values());
      list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      setBookings(list);
      const activeBookingIds = new Set(list.filter((x) => !x.deleted).map((x) => x.id));
      setAdminDuplicateCases((prev) => {
        if (prev.length === 0) return prev;
        const filtered = prev.filter((c) => {
          if (activeBookingIds.has(c.existingBookingId)) return true;
          if (!olderListenersRef.current.has('all') && c.existingDateOfUse && c.existingDateOfUse < bookingsLiveCutoff) {
            return true;
          }
          return false;
        });
        return filtered.length === prev.length ? prev : filtered;
      });
    };

    /** Apply one booking row. 'seed' = initial load (no alerts), 'quiet' = catch-up, 'live' = realtime. */
    const applyBookingRow = (row: Row, mode: 'seed' | 'quiet' | 'live'): Booking | null => {
      const b = rowToRecord<Booking>(row);
      const prev = liveMap.get(b.id);
      if (prev && typeof prev.updatedAt === 'number' && typeof b.updatedAt === 'number' && b.updatedAt < prev.updatedAt) {
        return null; // older than what we already have
      }
      if (mode === 'seed') {
        seedBookingRefs(b);
      } else {
        const known = prevVerificationStatusRef.current[b.id] !== undefined;
        handleBookingChange(b, mode === 'live' && known ? 'modified' : 'added');
      }
      liveMap.set(b.id, b);
      if (typeof b.updatedAt === 'number' && b.updatedAt > lastSyncMs) lastSyncMs = b.updatedAt;
      return b;
    };

    const removeBooking = (id: string) => {
      if (!id) return;
      liveMap.delete(id);
      publishBookings();
      void saveLocalBookings(bookingsStoreScope, { remove: [id] });
    };

    let syncing: Promise<void> | null = null;
    const syncBookingsDelta = () => {
      if (!initialDone) return Promise.resolve();
      if (syncing) return syncing;
      syncing = (async () => {
        try {
          const since = new Date(Math.max(0, lastSyncMs - BOOKINGS_SYNC_MARGIN_MS)).toISOString();
          const rows = await fetchRows('bookings', (q) => q.gt('updated_at', since));
          if (bookingsCancelled) return;
          const put = rows.map((r) => applyBookingRow(r, 'quiet')).filter(Boolean) as Booking[];
          publishBookings();
          if (put.length > 0) void saveLocalBookings(bookingsStoreScope, { put, lastSyncMs });
        } catch (error) {
          console.warn('[Bookings] Could not fetch changes', error);
        } finally {
          syncing = null;
        }
      })();
      return syncing;
    };

    // 2. Drug catalog: saved copy at once, then only the drugs changed since.
    const cachedDrugs = readDrugsCache();
    if (cachedDrugs) setDrugs(cachedDrugs.items);
    void syncDrugs(cachedDrugs ? 'delta' : 'full');

    // 3. Unresolved owing medicines (a short list).
    const owingMap = new Map<string, OwingMedication>();
    const publishOwing = () => {
      const list = Array.from(owingMap.values());
      list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      setOwingMeds(list);
    };
    const handleOwingChange = (om: OwingMedication, changeType: 'added' | 'modified' | 'removed') => {
      const isClerk = currentUser?.role === 'Pharmacy Stock Clerk' || currentUser?.roles?.includes('Pharmacy Stock Clerk');
      const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
      const isPharmacist = currentUser?.role === 'Pharmacist' || currentUser?.roles?.includes('Pharmacist');
      const langPref = localStorage.getItem('rxnexus_lang') || 'TH';
      const isThai = langPref === 'TH';

      const pendingMeds = (om.medications || []).filter(m => !m.received);
      const pendingCount = om.resolved ? 0 : pendingMeds.length;
      const prevPendingCount = prevOwingUnresolvedRef.current[om.id] ?? 0;
      prevOwingUnresolvedRef.current[om.id] = changeType === 'removed' ? 0 : pendingCount;

      if (changeType === 'removed' || om.resolved || pendingCount === 0) {
        // Stop active owing alerts for this booking immediately
        setAlerts((prev) => prev.filter((a) => !(a.bookingId === om.bookingId && a.category === 'owing')));
        return;
      }

      if (isClerk || isAdmin || isPharmacist) {
        const shouldNotify =
          (changeType === 'added' && Math.abs(Date.now() - new Date(om.createdAt).getTime()) < 60000) ||
          (changeType === 'modified' && pendingCount > prevPendingCount);

        if (shouldNotify) {
          const medsText = pendingMeds.map(m => `${m.drugName} x${m.quantity}`).join(', ');
          const locText = om.pharmacyLocation ? ` [${om.pharmacyLocation}]` : '';
          const alertMsg = isThai
            ? `🚨 รายการยาค้างจ่าย${locText}: ${om.patientName} (HN: ${om.hn}) ขาดยา: ${medsText}`
            : `🚨 OWING MEDS${locText}: ${om.patientName} (HN: ${om.hn}) missing: ${medsText}`;

          spawnAlert(alertMsg, 'info', om.bookingId, om.hn, 'owing');
        }
      }
    };
    const applyOwingRow = (id: string, row: Row | null) => {
      const om = row ? rowToRecord<OwingMedication>(row) : null;
      const prev = owingMap.get(id);
      if (!om || om.resolved) {
        if (prev) {
          owingMap.delete(id);
          handleOwingChange(om || prev, 'removed');
        }
      } else {
        owingMap.set(id, om);
        handleOwingChange(om, prev ? 'modified' : 'added');
      }
      publishOwing();
    };
    const refreshOwing = async () => {
      try {
        const rows = await fetchRows('owing_meds', (q) => q.eq('resolved', false));
        if (bookingsCancelled) return;
        const seen = new Set<string>();
        rows.forEach((r) => {
          seen.add(r.id);
          applyOwingRow(r.id, r);
        });
        Array.from(owingMap.keys()).forEach((id) => {
          if (!seen.has(id)) applyOwingRow(id, null);
        });
        publishOwing();
      } catch (error) {
        console.warn('[Owing] Could not load owing medicines', error);
      }
    };

    // 4. Admin: registrations waiting for approval (banner).
    const isAdminUser = currentUser.role === 'Admin';
    const refreshPendingUsers = async () => {
      if (!isAdminUser) return;
      try {
        const { data, error } = await supabase.from('app_users').select('id, data, updated_at').eq('approved', false);
        if (error) throw error;
        if (!bookingsCancelled) setPendingUsers(((data || []) as Row[]).map((r) => rowToRecord<User>(r)));
      } catch (error) {
        console.warn('[Users] Could not load pending registrations', error);
      }
    };

    // Changes made on this device show at once (the realtime copy follows).
    const stopLocalWrites = onLocalWrite((w) => {
      if (bookingsCancelled) return;
      if (w.table === 'bookings') {
        if (w.deleted || !w.row) {
          removeBooking(w.id);
        } else {
          const b = applyBookingRow(w.row, 'live');
          if (b) {
            publishBookings();
            void saveLocalBookings(bookingsStoreScope, { put: [b], lastSyncMs });
          }
        }
      } else if (w.table === 'drugs') {
        applyDrugChange(w.id, w.deleted ? null : w.row);
      } else if (w.table === 'owing_meds') {
        applyOwingRow(w.id, w.deleted ? null : w.row);
      } else if (w.table === 'users') {
        void refreshPendingUsers();
      }
    });

    let channel: ReturnType<typeof supabase.channel> | null = null;
    const startRealtime = () => {
      channel = supabase
        .channel(`rx-live-${currentUser.id}-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, (payload: any) => {
          if (bookingsCancelled) return;
          if (payload.eventType === 'DELETE') {
            removeBooking(payload.old?.id);
            return;
          }
          const b = applyBookingRow(payload.new as Row, 'live');
          if (b) {
            publishBookings();
            void saveLocalBookings(bookingsStoreScope, { put: [b], lastSyncMs });
          }
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'drugs' }, (payload: any) => {
          if (bookingsCancelled) return;
          if (payload.eventType === 'DELETE') applyDrugChange(payload.old?.id, null);
          else applyDrugChange(payload.new.id, payload.new as Row);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'owing_meds' }, (payload: any) => {
          if (bookingsCancelled) return;
          if (payload.eventType === 'DELETE') applyOwingRow(payload.old?.id, null);
          else applyOwingRow(payload.new.id, payload.new as Row);
        });
      if (isAdminUser) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table: 'app_users' }, () => {
          if (!bookingsCancelled) void refreshPendingUsers();
        });
      }
      let subscribedOnce = false;
      channel.subscribe((status: string) => {
        if (status !== 'SUBSCRIBED' || bookingsCancelled) return;
        // (Re)connected: fetch anything that changed while the connection was down.
        if (subscribedOnce) {
          void syncBookingsDelta();
          void syncDrugs('delta');
          void refreshOwing();
          void refreshPendingUsers();
        }
        subscribedOnce = true;
      });
    };

    // A tab that was in the background for a while catches up when it is shown again.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenSince = Date.now();
        return;
      }
      if (hiddenSince && Date.now() - hiddenSince > 60 * 1000) {
        void syncBookingsDelta();
        void syncDrugs('delta');
        void refreshOwing();
      }
      hiddenSince = 0;
    };
    document.addEventListener('visibilitychange', onVisibility);

    (async () => {
      const local = await loadLocalBookings(bookingsStoreScope);
      if (bookingsCancelled) return;
      const stale: string[] = [];
      local.bookings.forEach((b) => {
        if (b.deleted || !b.dateOfUse || b.dateOfUse < bookingsLiveCutoff) {
          stale.push(b.id);
          return;
        }
        liveMap.set(b.id, b);
        seedBookingRefs(b);
      });
      publishBookings();

      // Follow live changes from now on; the catch-up below covers anything before.
      startRealtime();
      void refreshOwing();
      void refreshPendingUsers();

      try {
        if (local.lastSyncMs === null) {
          // First open on this device/browser: read the live window once.
          const rows = await fetchRows('bookings', (q) => q.gte('date_of_use', bookingsLiveCutoff).eq('deleted', false));
          if (bookingsCancelled) return;
          liveMap.clear();
          rows.forEach((r) => applyBookingRow(r, 'seed'));
          lastSyncMs = maxUpdatedMs(rows, 0);
          publishBookings();
          await saveLocalBookings(bookingsStoreScope, {
            put: Array.from(liveMap.values()),
            remove: stale,
            lastSyncMs,
          });
        } else {
          lastSyncMs = local.lastSyncMs;
          if (stale.length > 0) void saveLocalBookings(bookingsStoreScope, { remove: stale });
        }
        initialDone = true;
        await syncBookingsDelta();
      } catch (error) {
        console.error('[Bookings] Could not load bookings', error);
        const langPref = localStorage.getItem('rxnexus_lang') || 'TH';
        spawnAlert(
          langPref === 'TH'
            ? '⚠️ โหลดข้อมูลใบจองไม่สำเร็จ กรุณาตรวจสอบอินเทอร์เน็ตแล้วรีเฟรชหน้าอีกครั้ง'
            : '⚠️ Could not load bookings. Check the connection and refresh the page.',
          'warning'
        );
      }
    })();

    return () => {
      bookingsCancelled = true;
      stopLocalWrites();
      document.removeEventListener('visibilitychange', onVisibility);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [dataReady, currentUser?.role, currentUser?.id, bookingsLiveCutoff, syncDrugs, applyDrugChange]);

  // ---- Admin data (all users, recent logs): only while a page that shows it is open ----
  const [adminFeedCounts, setAdminFeedCounts] = useState<{ users: number; logs: number }>({ users: 0, logs: 0 });
  const subscribeAdminFeed = useCallback((kind: 'users' | 'logs') => {
    setAdminFeedCounts((prev) => ({ ...prev, [kind]: prev[kind] + 1 }));
    return () => setAdminFeedCounts((prev) => ({ ...prev, [kind]: Math.max(0, prev[kind] - 1) }));
  }, []);
  const wantUsers = dataReady && currentUser?.role === 'Admin' && adminFeedCounts.users > 0;
  const wantLogs = dataReady && currentUser?.role === 'Admin' && adminFeedCounts.logs > 0;

  useEffect(() => {
    if (!wantUsers) {
      setAllUsers(null);
      return;
    }
    let alive = true;
    const load = async () => {
      try {
        const rows = await fetchRows('users');
        if (alive) setAllUsers(rows.map((r) => {
          const u = rowToRecord<User>(r);
          delete (u as any).updatedAt;
          return u;
        }));
      } catch (error) {
        console.warn('[Users] Could not load users', error);
      }
    };
    void load();
    const stopLocal = onLocalWrite((w) => {
      if (w.table === 'users') void load();
    });
    const ch = supabase
      .channel(`rx-users-${Date.now()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'app_users' }, () => void load())
      .subscribe();
    return () => {
      alive = false;
      stopLocal();
      void supabase.removeChannel(ch);
    };
  }, [wantUsers, currentUser?.id]);

  useEffect(() => {
    if (!wantLogs) return;
    let alive = true;
    const byId = new Map<string, SystemLog>();
    const publish = () => {
      const list = Array.from(byId.values());
      list.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
      setLogs(list.slice(0, LOGS_LISTEN_LIMIT));
    };
    const add = (row: Row | null) => {
      if (!row) return;
      const l = rowToRecord<SystemLog>(row);
      delete (l as any).updatedAt;
      byId.set(l.id, l);
    };
    // Logs grow forever; only the most recent entries are read.
    supabase
      .from('logs')
      .select('id, data, updated_at')
      .order('ts', { ascending: false })
      .limit(LOGS_LISTEN_LIMIT)
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) {
          console.warn('[Logs] Could not load logs', error);
          return;
        }
        ((data || []) as Row[]).forEach(add);
        publish();
      });
    const stopLocal = onLocalWrite((w) => {
      if (w.table === 'logs' && alive) {
        add(w.row);
        publish();
      }
    });
    const ch = supabase
      .channel(`rx-logs-${Date.now()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'logs' }, (payload: any) => {
        if (!alive) return;
        add(payload.new as Row);
        publish();
      })
      .subscribe();
    return () => {
      alive = false;
      stopLocal();
      void supabase.removeChannel(ch);
    };
  }, [wantLogs, currentUser?.id]);

  // ---- On-demand loading of bookings older than the live window ----
  // Each group is read once per session. Later edits to these bookings still arrive through
  // the live sync above, and live data wins when the two are merged.
  const listenOlderBookings = useCallback((key: string, build: QueryBuilder) => {
    if (olderListenersRef.current.has(key)) return false;
    let cancelled = false;
    olderListenersRef.current.set(key, () => { cancelled = true; });
    fetchRows('bookings', build).then((rows) => {
      if (cancelled) return;
      const list: Booking[] = rows.map((r) => rowToRecord<Booking>(r));
      setOlderBookingGroups((prev) => ({ ...prev, [key]: list }));
      if (key === 'all') setAllBookingsLoaded(true);
    }).catch((error) => {
      console.warn(`[Bookings] Could not load older bookings (${key})`, error);
      olderListenersRef.current.delete(key);
      if (key === 'all') setAllBookingsLoaded(false);
    });
    return true;
  }, []);

  const dropOlderBookings = useCallback((key: string) => {
    const unsub = olderListenersRef.current.get(key);
    if (unsub) unsub();
    olderListenersRef.current.delete(key);
    if (key === 'all') setAllBookingsLoaded(false);
    setOlderBookingGroups((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const ensureBookingsRange = useCallback((start: string, end: string) => {
    if (!currentUser || !start || start >= bookingsLiveCutoff) return;
    if (olderListenersRef.current.has('all')) return;
    const last = !end || end >= bookingsLiveCutoff ? bookingsLiveCutoff : end;
    let y = parseInt(start.slice(0, 4), 10);
    let m = parseInt(start.slice(5, 7), 10);
    const endY = parseInt(last.slice(0, 4), 10);
    const endM = parseInt(last.slice(5, 7), 10);
    if (isNaN(y) || isNaN(m) || isNaN(endY) || isNaN(endM)) return;
    let guard = 0;
    while ((y < endY || (y === endY && m <= endM)) && guard < 120) {
      const monthStart = `${y}-${String(m).padStart(2, '0')}-01`;
      const nextY = m === 12 ? y + 1 : y;
      const nextM = m === 12 ? 1 : m + 1;
      const nextMonthStart = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
      if (monthStart < bookingsLiveCutoff) {
        const upper = nextMonthStart < bookingsLiveCutoff ? nextMonthStart : bookingsLiveCutoff;
        listenOlderBookings(`month:${monthStart}`, (q) => q.gte('date_of_use', monthStart).lt('date_of_use', upper));
      }
      y = nextY;
      m = nextM;
      guard++;
    }
  }, [currentUser?.id, bookingsLiveCutoff, listenOlderBookings]);

  const loadAllBookings = useCallback(() => {
    if (!currentUser) return;
    if (listenOlderBookings('all', (q) => q.lt('date_of_use', bookingsLiveCutoff))) {
      // The full read covers everything; drop the smaller ones.
      Array.from(olderListenersRef.current.keys()).forEach((key) => {
        if (key !== 'all') dropOlderBookings(key);
      });
    }
  }, [currentUser?.id, bookingsLiveCutoff, listenOlderBookings, dropOlderBookings]);

  // Bookings that still have unresolved owing medicines must stay visible even when they are
  // older than the live window: read just those bookings, once each.
  useEffect(() => {
    if (!dataReady) return;
    const loadedIds = new Set(bookings.map((b) => b.id));
    owingMeds.forEach((om) => {
      if (om.resolved || !om.bookingId || loadedIds.has(om.bookingId)) return;
      listenOlderBookings(`id:${om.bookingId}`, (q) => q.eq('id', om.bookingId));
    });
  }, [owingMeds, bookings, dataReady, listenOlderBookings]);

  // Stop all on-demand reads when the user logs out or changes.
  useEffect(() => {
    const listeners = olderListenersRef.current;
    return () => {
      listeners.forEach((unsub) => unsub());
      listeners.clear();
      setOlderBookingGroups({});
      setAllBookingsLoaded(false);
    };
  }, [currentUser?.id]);

  // Staff sign in with username + password (checked by Supabase Auth; no password is stored in
  // the app's tables). The profile (name, roles, approval) comes from app_users.
  const login = async (username: string, password: string) => {
    setLoading(true);
    try {
      const email = usernameToEmail(username);
      const { data: signIn, error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password: authPassword(password),
      });
      if (signInError || !signIn.user) {
        const offline = /fetch|network/i.test(signInError?.message || '');
        return {
          success: false,
          error: offline
            ? (language === 'TH' ? 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบอินเทอร์เน็ต' : 'Cannot reach the server. Check the internet connection.')
            : 'Invalid User ID / Username or Password!'
        };
      }

      const { data: profileRow, error: profileError } = await supabase
        .from('app_users')
        .select('id, data, updated_at')
        .eq('auth_uid', signIn.user.id)
        .maybeSingle();
      if (profileError || !profileRow) {
        await supabase.auth.signOut();
        return {
          success: false,
          error: language === 'TH'
            ? 'ไม่พบข้อมูลผู้ใช้นี้ในระบบ กรุณาติดต่อผู้ดูแลระบบ'
            : 'No staff profile found for this account. Please contact your system administrator.'
        };
      }
      const matchedUser = { ...((profileRow as any).data || {}), id: (profileRow as any).id } as User;
      delete (matchedUser as any).updatedAt;
      delete (matchedUser as any).password;

      if (matchedUser.approved === false) {
        await supabase.auth.signOut();
        return {
          success: false,
          error: language === 'TH'
            ? 'บัญชีผู้ใช้นี้อยู่ระหว่างรอการอนุมัติการลงทะเบียนจาก Admin กรุณาติดต่อผู้ดูแลระบบ'
            : 'Your registration request is pending Admin approval. Please contact your system administrator.'
        };
      }

      setSessionUid(signIn.user.id);
      setAuthChecked(true);
      setCurrentUser(matchedUser);
      localStorage.setItem('rxnexus_user', JSON.stringify(matchedUser));
      spawnAlert(`Welcome back, ${matchedUser.name}!`, 'success');

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: matchedUser.id,
        userName: matchedUser.name,
        userRole: matchedUser.role,
        action: 'User Login',
        details: 'User logged in securely via Supabase Authentication.'
      };
      try {
        await setDoc(doc('logs', logId), newLog);
      } catch (logErr) {
        console.warn('Login log was not saved.', logErr);
      }

      return { success: true };
    } catch (e: any) {
      console.error('[Login Error]', e);
      return { success: false, error: e.message || 'Authentication failed' };
    } finally {
      setLoading(false);
    }
  };

  const logout = async () => {
    try {
      await supabase.auth.signOut();
    } catch (e) {
      console.error('[SignOut Error]', e);
    }
    setCurrentUser(null);
    localStorage.removeItem('rxnexus_user');
    setBookings([]);
    setDrugs([]);
    setAllUsers(null);
    setPendingUsers([]);
    setLogs([]);
    setAlerts([]);
  };

  // Clinician Reserve orders booking CRUD
  /**
   * An existing booking for the same patient (HN), same date of use, sharing at least one medicine.
   * Cancelled and deleted bookings don't count. Checks the server too, for bookings not loaded here.
   */
  const findDuplicateBooking = async (hn: string, dateOfUse: string, drugIds: string[], excludeId?: string): Promise<Booking | null> => {
    const hnDigits = (hn || '').replace(/\D/g, '');
    if (!hnDigits || !dateOfUse || drugIds.length === 0) return null;
    const wanted = new Set(drugIds);
    const matches = (x: Booking) =>
      x.id !== excludeId &&
      !(x as any).deleted &&
      !x.cancelStatus?.approved &&
      x.dateOfUse === dateOfUse &&
      (x.hn || '').replace(/\D/g, '') === hnDigits &&
      (x.medications || []).some((m) => wanted.has(m.drugId));
    const local = bookings.find(matches);
    if (local) return local;
    try {
      const rows = await fetchRows('bookings', (q) => q.eq('date_of_use', dateOfUse).eq('deleted', false));
      const remote = rows.map((r) => rowToRecord<Booking>(r)).find(matches);
      return remote || null;
    } catch (e) {
      console.warn('[createBooking] Could not check for duplicate bookings on server', e);
      return null;
    }
  };

  const createBooking = async (input: Partial<Booking> & { allowDuplicate?: boolean }) => {
    const { allowDuplicate, ...b } = input;
    setLoading(true);
    try {
      // Same patient + same date + same medicine already booked? Ask the user first
      // (a return booking for borrowed medicine is expected to look like this).
      if (!allowDuplicate && !b.returnFor) {
        const dup = await findDuplicateBooking(b.hn || '', b.dateOfUse || '', (b.medications || []).map((m) => m.drugId));
        if (dup) {
          return {
            success: false,
            duplicateOf: dup,
            error: `Duplicate of ${dup.id}`
          };
        }
      }

      const today = toLocalIsoDate();
      const todayStr = today.replace(/-/g, '');
      
      // Highest sequence already used today. Ask the server too, so a booking another
      // device saved a moment ago (or a deleted one) is never reused.
      const todayPrefix = `RXN-${todayStr}-`;
      let maxSeq = 0;
      bookings.forEach(x => {
        if (!x.id.startsWith(todayPrefix)) return;
        const seq = parseInt(x.id.slice(todayPrefix.length), 10);
        if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
      });
      try {
        maxSeq = Math.max(maxSeq, await maxIdSeqOnServer('bookings', todayPrefix));
      } catch (e) {
        console.warn('[createBooking] Could not read used booking numbers; relying on insert check', e);
      }

      let nextSeq = maxSeq + 1;
      let bookingId = `RXN-${todayStr}-${String(nextSeq).padStart(3, '0')}`;
      
      // Double check against any loaded bookings to guarantee absolute uniqueness
      while (bookings.some(x => x.id === bookingId)) {
        nextSeq++;
        bookingId = `RXN-${todayStr}-${String(nextSeq).padStart(3, '0')}`;
      }

      let safeImage = '';
      if (b.prescriptionImage) {
        const imgResult = await preparePrescriptionImageForSave(b.prescriptionImage, bookingId);
        safeImage = imgResult.value;
      }

      const newBooking: Booking = {
        id: bookingId,
        bookingDate: b.bookingDate || today,
        hn: b.hn || '',
        patientName: normalizePatientNamePrefix(b.patientName || ''),
        dateOfUse: b.dateOfUse || today,
        department: b.department || 'General Outpatient',
        pharmacyLocation: b.pharmacyLocation || '',
        mode: b.mode || 'General',
        medications: b.medications || [],
        totalAmount: Number(b.totalAmount) || 0,
        prescriptionImage: safeImage,
        regimen: b.regimen || '',
        note: b.note || '',
        staff: {
          doctor: b.staff?.doctor || '',
          nurse: b.staff?.nurse || '',
          pharmacist: b.staff?.pharmacist || '',
          creatorId: currentUser?.id || 'system',
          creatorName: currentUser?.name || 'Staff Member'
        },
        pharmacistVerification: b.pharmacistVerification || {
          status: 'Pending',
          verifiedBy: '',
          verifiedAt: ''
        },
        clerkVerification: b.clerkVerification || {
          status: 'Pending',
          verifiedBy: '',
          verifiedAt: ''
        },
        ...(b.cancelStatus ? { cancelStatus: b.cancelStatus } : {}),
        borrowInfo: b.borrowInfo || [],
        ...(b.returnFor ? { returnFor: b.returnFor } : {}),
        createdAt: new Date().toISOString()
      };

      // Create only if the number is still free; if another device took it, use the next one.
      // (A plain save would overwrite the other device's booking.)
      let created = false;
      for (let attempt = 0; attempt < 50 && !created; attempt++) {
        created = await insertNewDoc(doc('bookings', bookingId), newBooking);
        if (!created) {
          nextSeq++;
          bookingId = `RXN-${todayStr}-${String(nextSeq).padStart(3, '0')}`;
          newBooking.id = bookingId;
        }
      }
      if (!created) throw new Error('Could not find a free booking number. Please try again.');

      // Auto-resolve any unreturned borrow records across existing bookings matching this HN + booked drugs
      const normalizedTargetHn = (newBooking.hn || '').replace(/\D/g, '');
      const bookedDrugIds = new Set((newBooking.medications || []).map(m => m.drugId));
      let autoReturnedCount = 0;
      let autoReturnFor: Booking['returnFor'] | undefined;
      if (normalizedTargetHn && bookedDrugIds.size > 0) {
        for (const srcBooking of bookings) {
          if (!srcBooking.borrowInfo || srcBooking.borrowInfo.length === 0) continue;
          let modified = false;
          const updatedBorrowInfo = srcBooking.borrowInfo.map((bi) => {
            const normalizedDonorHn = (bi.borrowedFromHn || '').replace(/\D/g, '');
            if (!bi.returned && normalizedDonorHn === normalizedTargetHn && bookedDrugIds.has(bi.borrowedDrugId)) {
              modified = true;
              autoReturnedCount++;
              if (!autoReturnFor) {
                autoReturnFor = { borrowerBookingId: srcBooking.id, borrowerHn: srcBooking.hn, drugIds: [] };
              }
              if (autoReturnFor.borrowerBookingId === srcBooking.id && !autoReturnFor.drugIds!.includes(bi.borrowedDrugId)) {
                autoReturnFor.drugIds!.push(bi.borrowedDrugId);
              }
              return {
                ...bi,
                returned: true,
                returnBookingId: bookingId,
                returnedAt: new Date().toISOString(),
                returnedBy: currentUser?.name || 'Staff'
              };
            }
            return bi;
          });
          if (modified) {
            await updateDoc(doc('bookings', srcBooking.id), { borrowInfo: updatedBorrowInfo });
          }
        }
      }
      if (autoReturnFor && !newBooking.returnFor) {
        // Mark the new booking as a return booking so the stock room knows it replaces borrowed medicine
        newBooking.returnFor = autoReturnFor;
        try {
          await updateDoc(doc('bookings', bookingId), { returnFor: autoReturnFor });
        } catch (e) {
          console.warn('[Borrow] Could not tag return booking', e);
        }
      }
      if (autoReturnedCount > 0) {
        setAlerts((prev) => prev.filter((a) => !(a.category === 'borrow' && (a.hn || '').replace(/\D/g, '') === normalizedTargetHn)));
      }

      // Save tracking activity logs
      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Staff',
        userRole: currentUser?.role || 'Nurse',
        action: 'Create Booking',
        details: `Created reservation ${bookingId} for patient ${newBooking.patientName} (${newBooking.hn}) using ${newBooking.mode} drugs.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `บันทึกรายการจองยาสำเร็จ: เลขที่ใบจอง ${bookingId} สำหรับคนไข้ ${newBooking.patientName}!${autoReturnedCount > 0 ? ` (ตัดยอดคืนยายืมอัตโนมัติ ${autoReturnedCount} รายการ)` : ''}`
          : `Successfully booked medication order: ${bookingId} for ${newBooking.patientName}!${autoReturnedCount > 0 ? ` (Auto-resolved ${autoReturnedCount} borrowed item(s))` : ''}`,
        'success'
      );
      return { success: true, booking: newBooking };
    } catch (e: any) {
      handleDbError(e, OperationType.CREATE, 'bookings');
      return { success: false, error: e.message || 'Error saving booking reservation' };
    } finally {
      setLoading(false);
    }
  };

  const importBookingsFromExcel = async (
    items: Array<Omit<Booking, 'id' | 'createdAt'>>
  ): Promise<{ success: boolean; importedCount: number; error?: string }> => {
    if (currentUser?.role !== 'Admin') {
      return { success: false, importedCount: 0, error: 'Unauthorized: Admin role required' };
    }
    if (!items || items.length === 0) {
      return { success: false, importedCount: 0, error: 'No items to import' };
    }

    setLoading(true);
    try {
      const today = toLocalIsoDate();
      const todayStr = today.replace(/-/g, '');
      const todayPrefix = `RXN-${todayStr}-`;

      let maxSeq = 0;
      const usedIds = new Set(bookings.map((x) => x.id));
      bookings.forEach((x) => {
        if (x.id && x.id.startsWith(todayPrefix)) {
          const parts = x.id.split('-');
          if (parts.length >= 3) {
            const seq = parseInt(parts[2], 10);
            if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
          }
        }
      });

      try {
        maxSeq = Math.max(maxSeq, await maxIdSeqOnServer('bookings', todayPrefix));
      } catch (e) {
        console.warn('[Import] Could not read latest booking number from server', e);
      }

      let nextSeq = maxSeq + 1;
      let importedCount = 0;
      const nowIso = new Date().toISOString();

      for (const item of items) {
        let bookingId = `RXN-${todayStr}-${String(nextSeq).padStart(3, '0')}`;
        while (usedIds.has(bookingId)) {
          nextSeq++;
          bookingId = `RXN-${todayStr}-${String(nextSeq).padStart(3, '0')}`;
        }
        usedIds.add(bookingId);
        nextSeq++;

        const newBooking: Booking = {
          id: bookingId,
          bookingDate: String(item.bookingDate || today).slice(0, 32),
          hn: String(item.hn || '').slice(0, 32),
          patientName: normalizePatientNamePrefix(String(item.patientName || '')).slice(0, 256),
          dateOfUse: String(item.dateOfUse || today).slice(0, 32),
          department: item.department || 'General Outpatient',
          pharmacyLocation: item.pharmacyLocation || '',
          mode: item.mode === 'Oncology' ? 'Oncology' : 'General',
          medications: item.medications || [],
          totalAmount: Number(item.totalAmount) || 0,
          prescriptionImage: item.prescriptionImage || '',
          regimen: item.regimen || '',
          note: item.note || '',
          staff: {
            doctor: item.staff?.doctor || '',
            nurse: item.staff?.nurse || 'ไม่ระบุ',
            pharmacist: item.staff?.pharmacist || '',
            creatorId: currentUser?.id || 'admin',
            creatorName: currentUser?.name || 'Admin'
          },
          pharmacistVerification: item.pharmacistVerification || {
            status: 'Pending',
            verifiedBy: '',
            verifiedAt: ''
          },
          clerkVerification: item.clerkVerification || {
            status: 'Pending',
            verifiedBy: '',
            verifiedAt: ''
          },
          ...(item.cancelStatus ? { cancelStatus: item.cancelStatus } : {}),
          importSource: 'excel',
          createdAt: nowIso
        };

        // Insert only: if another device just took this number, move on to the next one.
        let created = await insertNewDoc(doc('bookings', bookingId), newBooking);
        for (let attempt = 0; !created && attempt < 50; attempt++) {
          do {
            bookingId = `RXN-${todayStr}-${String(nextSeq).padStart(3, '0')}`;
            nextSeq++;
          } while (usedIds.has(bookingId));
          usedIds.add(bookingId);
          newBooking.id = bookingId;
          created = await insertNewDoc(doc('bookings', bookingId), newBooking);
        }
        if (!created) throw new Error('Could not find a free booking number. Please try again.');
        importedCount++;
      }

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: nowIso,
        userId: currentUser?.id || 'admin',
        userName: currentUser?.name || 'Admin',
        userRole: 'Admin',
        action: 'Excel Batch Import',
        details: `Admin imported ${importedCount} historical/batch booking record(s) from Excel without overwriting existing records.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `นำเข้าข้อมูลจาก Excel สำเร็จจำนวน ${importedCount} รายการ (ข้อมูลเดิมในระบบปลอดภัย 100%)`
          : `Successfully imported ${importedCount} booking(s) from Excel!`,
        'success'
      );

      return { success: true, importedCount };
    } catch (e: any) {
      handleDbError(e, OperationType.CREATE, 'bookings');
      return { success: false, importedCount: 0, error: e.message || 'Excel import error' };
    } finally {
      setLoading(false);
    }
  };

  const addAdminDuplicateCases = (cases: DuplicateBookingCase[]) => {
    if (currentUser?.role !== 'Admin' || cases.length === 0) return;
    setAdminDuplicateCases((prev) => [...cases, ...prev]);
  };

  const resolveAdminDuplicateCase = async (
    caseId: string,
    action: 'discard' | 'import_new'
  ): Promise<{ success: boolean; error?: string }> => {
    if (currentUser?.role !== 'Admin') {
      return { success: false, error: 'Admin role required' };
    }
    const target = adminDuplicateCases.find((c) => c.id === caseId);
    if (!target) {
      return { success: false, error: 'Duplicate case not found' };
    }

    if (action === 'import_new') {
      const res = await importBookingsFromExcel([target.incomingBooking]);
      if (!res.success) {
        return { success: false, error: res.error };
      }
    } else {
      spawnAlert(
        language === 'TH'
          ? `ลบ/ข้ามรายการซ้ำของ ${target.incomingBooking.patientName} (HN: ${target.incomingBooking.hn}) แล้ว — ข้อมูลเดิมในระบบไม่ได้รับผลกระทบ`
          : `Removed duplicate case for ${target.incomingBooking.patientName} (${target.incomingBooking.hn}). Existing record preserved.`,
        'info'
      );
    }

    setAdminDuplicateCases((prev) => prev.filter((c) => c.id !== caseId));
    return { success: true };
  };

  const clearAdminDuplicateCases = () => {
    if (currentUser?.role !== 'Admin') return;
    setAdminDuplicateCases([]);
  };

  const purgeExcelImportedBookings = async (): Promise<{ success: boolean; deletedCount: number; error?: string }> => {
    if (currentUser?.role !== 'Admin') {
      return { success: false, deletedCount: 0, error: 'Unauthorized: Admin role required' };
    }
    setLoading(true);
    try {
      const excelBatchTimestamps = new Set(
        logs.filter((l) => l.action === 'Excel Batch Import').map((l) => l.timestamp)
      );
      const tsCounts = new Map<string, number>();
      bookings.forEach((b) => {
        if (b.createdAt) tsCounts.set(b.createdAt, (tsCounts.get(b.createdAt) || 0) + 1);
      });

      const toDelete = bookings.filter((b) => {
        if (b.importSource === 'excel') return true;
        if (b.createdAt && excelBatchTimestamps.has(b.createdAt)) return true;
        if (b.createdAt && (tsCounts.get(b.createdAt) || 0) > 1) return true;
        if (b.pharmacyLocation === 'Pharmacy A1' || b.pharmacyLocation === 'Pharmacy E3') return true;
        return false;
      });

      const deletedIds = new Set<string>();
      for (const b of toDelete) {
        await softDeleteBooking(b.id, currentUser?.name || 'Admin', { clearImage: true });
        deletedIds.add(b.id);
      }

      if (deletedIds.size > 0) {
        for (const ow of owingMeds) {
          if (deletedIds.has(ow.bookingId)) {
            await deleteDoc(doc('owing_meds', ow.id));
          }
        }
      }

      setAdminDuplicateCases([]);
      try {
        localStorage.removeItem('rxnexus_admin_duplicate_cases');
        localStorage.removeItem('rxnexus_prefill_excel_row');
        sessionStorage.removeItem('rxnexus_excel_import_draft');
        sessionStorage.removeItem('rxnexus_excel_import_draft_v2');
      } catch {
        // Ignore storage errors
      }

      const nowIso = new Date().toISOString();
      const logId = 'log-' + Date.now();
      await setDoc(doc('logs', logId), {
        id: logId,
        timestamp: nowIso,
        userId: currentUser?.id || 'admin',
        userName: currentUser?.name || 'Admin',
        userRole: 'Admin',
        action: 'Purge Excel Merged Bookings',
        details: `Admin purged ${deletedIds.size} previously imported/merged Excel booking(s) to re-import cleanly.`
      });

      spawnAlert(
        language === 'TH'
          ? `ลบข้อมูลที่นำเข้าจาก Excel ก่อนหน้าออกหมดแล้ว (${deletedIds.size} รายการ) พร้อมอัปโหลดไฟล์ใหม่ได้เลย`
          : `Cleared ${deletedIds.size} previously merged Excel booking(s). Ready for fresh import!`,
        'success'
      );
      return { success: true, deletedCount: deletedIds.size };
    } catch (e: any) {
      handleDbError(e, OperationType.DELETE, 'bookings');
      return { success: false, deletedCount: 0, error: e.message || 'Error purging Excel bookings' };
    } finally {
      setLoading(false);
    }
  };

  const updateBooking = async (id: string, b: Partial<Booking>) => {
    setLoading(true);
    try {
      const docRef = doc('bookings', id);
      const existing = bookings.find((x) => x.id === id);
      const updateData: any = {};
      if (b.hn) updateData.hn = b.hn;
      if (b.patientName) updateData.patientName = normalizePatientNamePrefix(b.patientName);
      if (b.bookingDate) updateData.bookingDate = b.bookingDate;
      if (b.dateOfUse) updateData.dateOfUse = b.dateOfUse;
      if (b.department) updateData.department = b.department;
      if (b.pharmacyLocation !== undefined) updateData.pharmacyLocation = b.pharmacyLocation;
      if (b.mode) updateData.mode = b.mode;
      if (b.regimen !== undefined) updateData.regimen = b.regimen;
      if (b.note !== undefined) updateData.note = b.note;
      if (b.medications) updateData.medications = b.medications;
      if (b.totalAmount !== undefined) updateData.totalAmount = b.totalAmount;
      if (b.prescriptionImage !== undefined) {
        if (b.prescriptionImage === '') {
          if (isStorageUrl(existing?.prescriptionImage)) {
            await deletePrescriptionFromStorage(existing?.prescriptionImage);
          }
          updateData.prescriptionImage = '';
        } else if (b.prescriptionImage !== existing?.prescriptionImage) {
          const imgResult = await preparePrescriptionImageForSave(b.prescriptionImage, id);
          updateData.prescriptionImage = imgResult.value;
          updateData.imageClearedAt = '';
          updateData.imageClearedBy = '';
        } else {
          updateData.prescriptionImage = b.prescriptionImage;
        }
      }
      if (b.imageClearedAt !== undefined) updateData.imageClearedAt = b.imageClearedAt;
      if (b.imageClearedBy !== undefined) updateData.imageClearedBy = b.imageClearedBy;
      if (b.medicineReceived !== undefined) updateData.medicineReceived = b.medicineReceived;
      if (b.pdfPrinted !== undefined) updateData.pdfPrinted = b.pdfPrinted;
      if (b.stickerPrinted !== undefined) updateData.stickerPrinted = b.stickerPrinted;
      if (b.editNotice !== undefined) updateData.editNotice = b.editNotice;
      
      if (b.holdStatus !== undefined) {
        const currentHold = existing?.holdStatus || {};
        updateData.holdStatus = {
          isHeld: b.holdStatus.isHeld !== undefined ? b.holdStatus.isHeld : (currentHold.isHeld || false),
          reason: b.holdStatus.reason !== undefined ? b.holdStatus.reason : (currentHold.reason || ''),
          notifyingNurse: b.holdStatus.notifyingNurse !== undefined ? b.holdStatus.notifyingNurse : (currentHold.notifyingNurse || (currentHold as any).notifiedNurse || ''),
          heldAt: b.holdStatus.heldAt !== undefined ? b.holdStatus.heldAt : (currentHold.heldAt || (currentHold as any).timestamp || ''),
          unholdReason: b.holdStatus.unholdReason !== undefined ? b.holdStatus.unholdReason : (currentHold.unholdReason || ''),
          unholdNurse: b.holdStatus.unholdNurse !== undefined ? b.holdStatus.unholdNurse : (currentHold.unholdNurse || ''),
          unheldAt: b.holdStatus.unheldAt !== undefined ? b.holdStatus.unheldAt : (currentHold.unheldAt || '')
        };
      } else {
        // preserve existing if not explicitly passed
        if (existing?.holdStatus) updateData.holdStatus = existing.holdStatus;
      }

      if (b.rolloverStatus !== undefined) {
        updateData.rolloverStatus = b.rolloverStatus;
      } else {
        if (existing?.rolloverStatus) updateData.rolloverStatus = existing.rolloverStatus;
      }

      if (b.pharmacistVerification !== undefined) {
        const currentPV = existing?.pharmacistVerification || {};
        updateData.pharmacistVerification = {
          ...currentPV,
          ...b.pharmacistVerification
        };
      } else {
        if (existing?.pharmacistVerification) updateData.pharmacistVerification = existing.pharmacistVerification;
      }

      if (b.cancelStatus !== undefined) {
        updateData.cancelStatus = b.cancelStatus;
      } else if (existing?.cancelStatus) {
        updateData.cancelStatus = existing.cancelStatus;
      }

      if (b.stockVerification !== undefined) {
        updateData.stockVerification = b.stockVerification;
      } else if (existing?.stockVerification) {
        updateData.stockVerification = existing.stockVerification;
      }

      if (b.borrowInfo !== undefined) {
        updateData.borrowInfo = b.borrowInfo;
      } else if (existing?.borrowInfo) {
        updateData.borrowInfo = existing.borrowInfo;
      }

      if (b.clerkVerification !== undefined) {
        const currentCV = existing?.clerkVerification || {};
        updateData.clerkVerification = {
          status: b.clerkVerification.status !== undefined ? b.clerkVerification.status : (currentCV.status || 'Pending'),
          verifiedBy: b.clerkVerification.verifiedBy !== undefined ? b.clerkVerification.verifiedBy : (currentCV.verifiedBy || ''),
          verifiedAt: b.clerkVerification.verifiedAt !== undefined ? b.clerkVerification.verifiedAt : (currentCV.verifiedAt || ''),
          orderedBy: b.clerkVerification.orderedBy !== undefined ? b.clerkVerification.orderedBy : (currentCV.orderedBy || ''),
          orderedAt: b.clerkVerification.orderedAt !== undefined ? b.clerkVerification.orderedAt : (currentCV.orderedAt || ''),
          ...(b.clerkVerification.orderNote !== undefined || currentCV.orderNote ? { orderNote: b.clerkVerification.orderNote !== undefined ? b.clerkVerification.orderNote : currentCV.orderNote } : {}),
          ...(b.clerkVerification.arrivalNote !== undefined || currentCV.arrivalNote ? { arrivalNote: b.clerkVerification.arrivalNote !== undefined ? b.clerkVerification.arrivalNote : currentCV.arrivalNote } : {})
        };
      } else {
        if (existing?.clerkVerification) updateData.clerkVerification = existing.clerkVerification;
      }

      if (b.staff) {
        const currentStaff = existing?.staff || {};
        updateData.staff = {
          doctor: b.staff.doctor !== undefined ? b.staff.doctor : (currentStaff.doctor || ''),
          nurse: b.staff.nurse !== undefined ? b.staff.nurse : (currentStaff.nurse || ''),
          pharmacist: b.staff.pharmacist !== undefined ? b.staff.pharmacist : (currentStaff.pharmacist || ''),
          creatorId: b.staff.creatorId !== undefined ? b.staff.creatorId : (currentStaff.creatorId || currentUser?.id || 'system'),
          creatorName: b.staff.creatorName !== undefined ? b.staff.creatorName : (currentStaff.creatorName || currentUser?.name || 'Staff Member')
        };
      } else {
        if (existing?.staff) updateData.staff = existing.staff;
      }

      await updateDoc(docRef, updateData);

      // Audit logs
      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Staff',
        userRole: currentUser?.role || 'Nurse',
        action: 'Update Booking',
        details: `Edited reservation ${id} details systematically.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `อัปเดตข้อมูลใบจอง ${id} เรียบร้อยแล้ว`
          : `Booking order ${id} updated systematically.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `bookings/${id}`);
      return { success: false, error: e.message || 'Error updating booking' };
    } finally {
      setLoading(false);
    }
  };

  const deleteBooking = async (id: string) => {
    setLoading(true);
    try {
      const existing = bookings.find((x) => x.id === id);
      if (existing?.prescriptionImage && isStorageUrl(existing.prescriptionImage)) {
        await deletePrescriptionFromStorage(existing.prescriptionImage);
      }
      await softDeleteBooking(id, currentUser?.name || currentUser?.id || 'system', {
        clearImage: !!(existing?.prescriptionImage && isStorageUrl(existing.prescriptionImage)),
      });

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Staff',
        userRole: currentUser?.role || 'Admin',
        action: 'Delete Booking',
        details: `Deleted booking record ${id} permanently.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ลบประวัติการจองยาของหมายเลข ${id} ออกจากระบบถาวรแล้ว`
          : `Medication booking record ${id} was permanently removed.`,
        'info'
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.DELETE, `bookings/${id}`);
      return { success: false, error: e.message || 'Error removing booking' };
    } finally {
      setLoading(false);
    }
  };

  const verifyPharmacist = async (id: string, phLocation?: string, phName?: string) => {
    setLoading(true);
    try {
      const docRef = doc('bookings', id);
      const booking = bookings.find((b) => b.id === id);
      
      const updateData: any = {
        pharmacistVerification: {
          status: 'Verified',
          verifiedBy: phName || currentUser?.name || 'Pharmacist Coordinator',
          verifiedAt: new Date().toISOString()
        }
      };

      if (phLocation) {
        updateData.pharmacyLocation = phLocation;
      }

      if (phName) {
        // The save merges top-level fields only, so send the whole staff object.
        const currentStaff = booking?.staff || (await getDocData<Booking>(docRef))?.staff || {};
        updateData.staff = { ...currentStaff, pharmacist: phName };
      }

      await updateDoc(docRef, updateData);

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'pharmacist',
        userName: currentUser?.name || 'Pharmacist',
        userRole: currentUser?.role || 'Pharmacist',
        action: 'Verify Ordered Medication',
        details: `Approved verification of drug allocation for ${id}.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ทบทวนและตรวจสอบใบสั่งยาเลขที่ ${id} สำเร็จ!`
          : `Pharmacist Verified order ${id} successfully!`,
        'success'
      );
      return true;
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `bookings/${id}`);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const rejectPharmacistVerification = async (id: string, reason: string, note?: string) => {
    setLoading(true);
    try {
      const docRef = doc('bookings', id);
      const booking = bookings.find((b) => b.id === id);
      const updateData: any = {
        pharmacistVerification: {
          status: 'Rejected',
          rejectionReason: reason,
          rejectionNote: note || '',
          rejectedBy: currentUser?.name || 'Pharmacist Reviewer',
          rejectedAt: new Date().toISOString(),
          verifiedBy: '',
          verifiedAt: '',
          reverifyRequested: false
        }
      };
      await updateDoc(docRef, updateData);

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'pharmacist',
        userName: currentUser?.name || 'Pharmacist',
        userRole: currentUser?.role || 'Pharmacist',
        action: 'Reject Order Verification',
        details: `Pharmacist rejected verification for ${id}. Reason: ${reason}. Note: ${note || '-'}. Notification dispatched to booking creator.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `บันทึกผล Verify ไม่ผ่านสำหรับใบสั่งยา ${id} สำเร็จ! แจ้งเตือนไปยังผู้จองแล้ว`
          : `Marked verification as Not Approved for ${id}. Notification dispatched to booking creator.`,
        'info',
        id,
        booking?.hn
      );
      return true;
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `bookings/${id}`);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const reverifyPharmacist = async (id: string, phLocation?: string, phName?: string) => {
    return await verifyPharmacist(id, phLocation, phName);
  };

  const requestCancelBooking = async (id: string, reason: string, requestedByName: string) => {
    setLoading(true);
    try {
      const docRef = doc('bookings', id);
      const booking = bookings.find((b) => b.id === id);
      const updateData: any = {
        cancelStatus: {
          isRequested: true,
          reason: reason.trim(),
          requestedByName: requestedByName.trim() || currentUser?.name || 'Staff',
          requestedAt: new Date().toISOString(),
          approved: false,
          rejected: false
        }
      };
      await updateDoc(docRef, updateData);

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'staff',
        userName: currentUser?.name || 'Staff',
        userRole: currentUser?.role || 'Nurse',
        action: 'Request Booking Cancellation',
        details: `Cancellation requested for ${id} by ${requestedByName}. Reason: ${reason}.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ส่งคำขอยกเลิกรายการจองยา ${id} สำเร็จ! สถานะเป็น Request on process รอการอนุมัติ`
          : `Cancellation request submitted for ${id}! Status is now Request on process pending approval.`,
        'info',
        id,
        booking?.hn
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `bookings/${id}`);
      return { success: false, error: e.message || 'Error submitting cancellation' };
    } finally {
      setLoading(false);
    }
  };

  const approveCancelBooking = async (id: string) => {
    setLoading(true);
    try {
      const docRef = doc('bookings', id);
      const booking = bookings.find((b) => b.id === id);
      const existingCancel = booking?.cancelStatus || {
        reason: 'Cancellation approved',
        requestedByName: 'Staff',
        requestedAt: new Date().toISOString()
      };
      const updateData: any = {
        cancelStatus: {
          ...existingCancel,
          isRequested: false,
          approved: true,
          rejected: false,
          reviewedBy: currentUser?.name || 'Admin/Pharmacist',
          reviewedAt: new Date().toISOString()
        }
      };
      await updateDoc(docRef, updateData);

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Staff',
        userRole: currentUser?.role || 'Admin',
        action: 'Approve Booking Cancellation',
        details: `Approved cancellation of reservation ${id}. Booking is now cancelled.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `อนุมัติยกเลิกรายการจองยา ${id} เรียบร้อยแล้ว`
          : `Booking cancellation approved for ${id}.`,
        'success',
        id,
        booking?.hn
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `bookings/${id}`);
      return { success: false, error: e.message || 'Error approving cancellation' };
    } finally {
      setLoading(false);
    }
  };

  const rejectCancelBooking = async (id: string, reviewNote?: string) => {
    setLoading(true);
    try {
      const docRef = doc('bookings', id);
      const booking = bookings.find((b) => b.id === id);
      const existingCancel = booking?.cancelStatus || {
        reason: '',
        requestedByName: 'Staff',
        requestedAt: new Date().toISOString()
      };
      const updateData: any = {
        cancelStatus: {
          ...existingCancel,
          isRequested: false,
          approved: false,
          rejected: true,
          reviewedBy: currentUser?.name || 'Admin/Pharmacist',
          reviewedAt: new Date().toISOString(),
          reviewNote: reviewNote || ''
        }
      };
      await updateDoc(docRef, updateData);

      spawnAlert(
        language === 'TH'
          ? `ปฏิเสธคำขอยกเลิกรายการจองยา ${id} รายการจองยังคงมีผลตามปกติ`
          : `Cancellation request rejected for ${id}.`,
        'info',
        id,
        booking?.hn
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `bookings/${id}`);
      return { success: false, error: e.message || 'Error rejecting cancellation' };
    } finally {
      setLoading(false);
    }
  };

  const stockReverifyOrder = async (id: string, approved: boolean, notes?: string, rejectionReason?: string) => {
    setLoading(true);
    try {
      const docRef = doc('bookings', id);
      const booking = bookings.find((b) => b.id === id);
      const updateData: any = {};
      if (approved) {
        updateData.stockVerification = {
          status: 'Verified',
          verifiedBy: currentUser?.name || 'Stock Clerk',
          verifiedAt: new Date().toISOString(),
          notes: notes || ''
        };
        // Re-verifying pushes it to dashboard as an active / freshly reverified queue
        const currentPv = booking?.pharmacistVerification || (await getDocData<Booking>(docRef))?.pharmacistVerification;
        updateData.pharmacistVerification = {
          ...(currentPv || { status: 'Pending', verifiedBy: '', verifiedAt: '' }),
          resubmittedAt: new Date().toISOString()
        };
      } else {
        updateData.stockVerification = {
          status: 'Rejected',
          verifiedBy: currentUser?.name || 'Stock Clerk',
          verifiedAt: new Date().toISOString(),
          rejectionReason: rejectionReason || notes || 'Stock verification rejected',
          notes: notes || ''
        };
      }
      await updateDoc(docRef, updateData);

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'stock',
        userName: currentUser?.name || 'Stock Clerk',
        userRole: currentUser?.role || 'Pharmacy Stock Clerk',
        action: approved ? 'Stock Order Re-verify Approved' : 'Stock Order Re-verify Rejected',
        details: `Stock performed order re-verification for ${id}. Status: ${approved ? 'Verified' : 'Rejected'}. Notes: ${notes || '-'}`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? (approved ? `ทวนสอบ Order สำเร็จ: รายการจองยา ${id} ได้รับการ Re-verify จากฝ่ายคลังยาแล้ว` : `ทวนสอบ Order ไม่ผ่าน: แจ้งเตือนไปยังผู้สั่งจองแล้ว`)
          : (approved ? `Stock Re-verified order ${id} successfully!` : `Stock verification rejected for ${id}.`),
        approved ? 'success' : 'info',
        id,
        booking?.hn
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `bookings/${id}`);
      return { success: false, error: e.message || 'Error in stock reverify' };
    } finally {
      setLoading(false);
    }
  };

  const markBorrowedMedReturned = async (bookingId: string, borrowedIndex: number, returnBookingId?: string) => {
    try {
      const docRef = doc('bookings', bookingId);
      const booking = bookings.find(b => b.id === bookingId);
      if (!booking || !booking.borrowInfo || !booking.borrowInfo[borrowedIndex]) return;

      const updatedBorrowInfo = [...booking.borrowInfo];
      updatedBorrowInfo[borrowedIndex] = {
        ...updatedBorrowInfo[borrowedIndex],
        returned: true,
        returnBookingId: returnBookingId || '',
        returnedAt: new Date().toISOString(),
        returnedBy: currentUser?.name || 'Staff'
      };

      await updateDoc(docRef, { borrowInfo: updatedBorrowInfo });
      spawnAlert(
        language === 'TH' ? 'บันทึกการคืนยาที่ยืมเรียบร้อยแล้ว' : 'Borrowed medication marked as returned!',
        'success',
        bookingId,
        booking.hn
      );
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `bookings/${bookingId}`);
    }
  };

  const verifyClerk = async (id: string, operatorName?: string, notes?: string) => {
    setLoading(true);
    try {
      const booking = bookings.find((b) => b.id === id);
      if (!booking) {
        throw new Error('Booking not found');
      }

      const docRef = doc('bookings', id);
      const currentClerkStatus = booking.clerkVerification?.status || 'Pending';

      const baseClerk = booking.clerkVerification || {
        status: 'Pending',
        verifiedBy: '',
        verifiedAt: '',
        orderedBy: '',
        orderedAt: ''
      };

      const nextClerkVerification: any = { ...baseClerk };
      const actor = operatorName?.trim() || currentUser?.name || 'Pharmacy Stock Clerk';
      const nowIso = new Date().toISOString();
      const noteClean = notes?.trim() || '';
      let actionDetails = '';
      let successMsg = '';
      let actionName = 'Stock Delivered';

      if (currentClerkStatus === 'Pending') {
        nextClerkVerification.status = 'Accepted';
        nextClerkVerification.orderedBy = actor;
        nextClerkVerification.orderedAt = nowIso;
        if (noteClean) nextClerkVerification.orderNote = noteClean;
        actionDetails = `Confirmed Step 1 (Purchase Order) for booking ${id} by ${actor} at ${nowIso}.${noteClean ? ` Note: ${noteClean}` : ''}`;
        successMsg = language === 'TH'
          ? `ยืนยันการสั่งซื้อยา ${id} เรียบร้อยแล้ว (โดย ${actor})`
          : `Confirmed purchase order for ${id} (by ${actor})!`;
        actionName = 'Clerk Order Initiated';
      } else if (currentClerkStatus === 'Accepted') {
        nextClerkVerification.status = 'Ready-to-use';
        nextClerkVerification.verifiedBy = actor;
        nextClerkVerification.verifiedAt = nowIso;
        if (noteClean) nextClerkVerification.arrivalNote = noteClean;
        actionDetails = `Confirmed Step 2 (Stock Arrived) for booking ${id} by ${actor} at ${nowIso}.${noteClean ? ` Note: ${noteClean}` : ''}`;
        successMsg = language === 'TH'
          ? `ยืนยันของมาถึงสำหรับ ${id} เรียบร้อยแล้ว (โดย ${actor})`
          : `Confirmed stock arrival for ${id} (by ${actor})!`;
        actionName = 'Stock Delivered';
      } else {
        return true;
      }

      await updateDoc(docRef, {
        clerkVerification: nextClerkVerification
      });

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: nowIso,
        userId: currentUser?.id || 'clerk',
        userName: actor,
        userRole: currentUser?.role || 'Pharmacy Stock Clerk',
        action: actionName,
        details: actionDetails
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(successMsg, 'success', id, booking.hn);
      return true;
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `bookings/${id}`);
      return false;
    } finally {
      setLoading(false);
    }
  };

  // Pharmaceutical medication drugs catalog CRUD
  const createDrug = async (d: Partial<Drug>) => {
    setLoading(true);
    try {
      const drugId = d.id || 'drg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
      const newDrug: Drug = {
        id: drugId,
        name: d.name || '',
        stockCode: d.stockCode || 'GEN000',
        type: d.type || 'General',
        prices: {
          employee: Number(d.prices?.employee) || 0,
          opd: Number(d.prices?.opd) || 0,
          ipd: Number(d.prices?.ipd) || 0,
          it: Number(d.prices?.it) || 0
        }
      };

      await setDoc(doc('drugs', drugId), newDrug);
      updateDrugsStateAndCache((prev) => [...prev.filter((x) => x.id !== drugId), newDrug]);

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Pharmacist',
        userRole: currentUser?.role || 'Pharmacist',
        action: 'Register Drug',
        details: `Added new pharmaceutical medicine: ${newDrug.name} (${newDrug.stockCode}).`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `เพิ่มเวชภัณฑ์ยาใหม่เข้าคลังสำเร็จ: ${newDrug.name}`
          : `Added medication catalog line: ${newDrug.name}.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.CREATE, 'drugs');
      return { success: false, error: e.message || 'Error adding drug' };
    } finally {
      setLoading(false);
    }
  };

  const updateDrug = async (id: string, d: Partial<Drug>) => {
    setLoading(true);
    try {
      const docRef = doc('drugs', id);
      const updateData: any = {};
      if (d.name) updateData.name = d.name;
      if (d.type) updateData.type = d.type;
      if (d.stockCode) updateData.stockCode = d.stockCode;
      if (d.prices) {
        updateData.prices = {
          employee: Number(d.prices.employee) || 0,
          opd: Number(d.prices.opd) || 0,
          ipd: Number(d.prices.ipd) || 0,
          it: Number(d.prices.it) || 0
        };
      }

      await updateDoc(docRef, updateData);
      updateDrugsStateAndCache((prev) => prev.map((x) => (x.id === id ? { ...x, ...updateData } : x)));

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Pharmacist',
        userRole: currentUser?.role || 'Pharmacist',
        action: 'Update Drug',
        details: `Updated drug items properties/prices for ${d.name || id}.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `อัปเดตข้อมูลเวชภัณฑ์ยาเรียบร้อยแล้ว`
          : `Updated drug properties successfully.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error updating drug' };
    } finally {
      setLoading(false);
    }
  };

  const deleteDrug = async (id: string) => {
    setLoading(true);
    try {
      await deleteDoc(doc('drugs', id));
      updateDrugsStateAndCache((prev) => prev.filter((x) => x.id !== id));

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Pharmacist',
        userRole: currentUser?.role || 'Pharmacist',
        action: 'Remove Drug',
        details: `Removed drug catalog item id: ${id} from storage tracking.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ลบเวชภัณฑ์ยาออกจากระบบคลังข้อมูลเรียบร้อยแล้ว`
          : 'Drug item was removed from system indexing ledger.',
        'info'
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.DELETE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error deleting drug' };
    } finally {
      setLoading(false);
    }
  };

  const requestDeleteDrug = async (id: string, reason: string) => {
    setLoading(true);
    try {
      const docRef = doc('drugs', id);
      const patch = {
        deleteRequested: true,
        deleteReason: reason,
        deleteRequestedBy: currentUser?.name || currentUser?.username || 'Staff',
        deleteRequestedAt: new Date().toISOString()
      };
      await updateDoc(docRef, patch);
      updateDrugsStateAndCache((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)));

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Staff',
        userRole: currentUser?.role || 'Pharmacist',
        action: 'Request Drug Deletion',
        details: `Requested deletion of drug id: ${id}. Reason: ${reason}`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ยื่นส่งคำร้องขอลบเวชภัณฑ์สำเร็จ รอผู้ดูแลอนุมัติ`
          : `Submitted drug deletion request. Awaiting Admin approval.`,
        'info'
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error submitting deletion request' };
    } finally {
      setLoading(false);
    }
  };

  const rejectDeleteDrug = async (id: string) => {
    setLoading(true);
    try {
      const docRef = doc('drugs', id);
      const patch = {
        deleteRequested: false,
        deleteReason: '',
        deleteRequestedBy: '',
        deleteRequestedAt: ''
      };
      await updateDoc(docRef, patch);
      updateDrugsStateAndCache((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)));

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Admin',
        userRole: currentUser?.role || 'Admin',
        action: 'Reject Drug Deletion',
        details: `Rejected deletion request of drug id: ${id}.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ปฏิเสธคำขอลบเวชภัณฑ์ เก็บรายการยาไว้ในระบบตามเดิม`
          : `Rejected drug deletion request. Item is retained.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error rejecting deletion request' };
    } finally {
      setLoading(false);
    }
  };

  const requestEditDrug = async (id: string, d: Partial<Drug>) => {
    setLoading(true);
    try {
      const docRef = doc('drugs', id);
      const proposed = {
        name: d.name || '',
        stockCode: d.stockCode || '',
        type: (d.type || 'General') as 'General' | 'Oncology',
        prices: {
          employee: Number(d.prices?.employee) || 0,
          opd: Number(d.prices?.opd) || 0,
          ipd: Number(d.prices?.ipd) || 0,
          it: Number(d.prices?.it) || 0
        }
      };

      const patch = {
        editRequested: true,
        editRequestedBy: currentUser?.name || currentUser?.username || 'Pharmacist',
        editRequestedAt: new Date().toISOString(),
        editRequest: proposed
      };
      await updateDoc(docRef, patch);
      updateDrugsStateAndCache((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)));

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Staff',
        userRole: currentUser?.role || 'Pharmacist',
        action: 'Request Drug Edit',
        details: `Requested edit of drug id: ${id}. Proposed name: ${proposed.name}`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ยื่นส่งคำร้องขอแก้ไขข้อมูลเวชภัณฑ์สำเร็จ รอผู้ดูแลอนุมัติ`
          : `Submitted drug modification request. Awaiting Admin approval.`,
        'info'
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error submitting modification request' };
    } finally {
      setLoading(false);
    }
  };

  const approveEditDrug = async (id: string) => {
    setLoading(true);
    try {
      const docRef = doc('drugs', id);
      const drugInList = drugs.find(d => d.id === id);
      if (!drugInList || !drugInList.editRequest) {
        throw new Error('No pending changes found for this drug item');
      }

      const prop = drugInList.editRequest;
      const nextPrices = {
        employee: Number(prop.prices.employee) || 0,
        opd: Number(prop.prices.opd) || 0,
        ipd: Number(prop.prices.ipd) || 0,
        it: Number(prop.prices.it) || 0
      };
      await updateDoc(docRef, {
        name: prop.name,
        type: prop.type,
        stockCode: prop.stockCode,
        prices: nextPrices,
        editRequested: false,
        editRequestedBy: '',
        editRequestedAt: '',
        editRequest: null
      });
      updateDrugsStateAndCache((prev) =>
        prev.map((x) =>
          x.id === id
            ? {
                ...x,
                name: prop.name,
                type: prop.type,
                stockCode: prop.stockCode,
                prices: nextPrices,
                editRequested: false,
                editRequestedBy: '',
                editRequestedAt: '',
                editRequest: undefined
              }
            : x
        )
      );

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Admin',
        userRole: currentUser?.role || 'Admin',
        action: 'Approve Drug Edit',
        details: `Approved edit changes for drug id: ${id}. Applied name: ${prop.name}`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `อนุมัติคำขอแก้ไขข้อมูลเวชภัณฑ์และปรับใช้ข้อมูลใหม่เรียบร้อยแล้ว!`
          : `Approved drug modification. New parameters applied.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error approving drug edit' };
    } finally {
      setLoading(false);
    }
  };

  const rejectEditDrug = async (id: string) => {
    setLoading(true);
    try {
      const docRef = doc('drugs', id);
      await updateDoc(docRef, {
        editRequested: false,
        editRequestedBy: '',
        editRequestedAt: '',
        editRequest: null
      });
      updateDrugsStateAndCache((prev) =>
        prev.map((x) =>
          x.id === id
            ? { ...x, editRequested: false, editRequestedBy: '', editRequestedAt: '', editRequest: undefined }
            : x
        )
      );

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Admin',
        userRole: currentUser?.role || 'Admin',
        action: 'Reject Drug Edit',
        details: `Rejected edit request of drug id: ${id}.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ปฏิเสธคำขอแก้ไขข้อมูลเวชภัณฑ์ เก็บรักษาข้อมูลเดิมไว้`
          : `Rejected drug edit request. Original parameters preserved.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.UPDATE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error rejecting edit request' };
    } finally {
      setLoading(false);
    }
  };

  // Staff User profiles CRUD
  const createUser = async (usr: Partial<User> & { password?: string }) => {
    setLoading(true);
    try {
      const newUserId = usr.id || 'usr-' + Date.now();
      const username = (usr.username || '').trim();
      const password = usr.password || 'password123';
      const newUser: User = {
        id: newUserId,
        username,
        name: usr.name || '',
        role: usr.role || 'Nurse',
        roles: usr.roles || [usr.role || 'Nurse'],
        approved: true // Admin created is auto-approved
      };

      const { data: free } = await supabase.rpc('rx_username_available', { p_username: username });
      if (free === false) {
        return { success: false, error: 'Username / Staff ID already taken!' };
      }

      // Sign-in account first (Supabase Auth keeps only a hash of the password).
      const account = await ensureAuthAccount(username, password);
      if (!account.uid) {
        return { success: false, error: account.error || 'Could not create the sign-in account' };
      }
      const { error } = await supabase.from('app_users').insert({ id: newUserId, data: newUser, auth_uid: account.uid });
      if (error) throw error;

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'admin',
        userName: currentUser?.name || 'Administrator',
        userRole: currentUser?.role || 'Admin',
        action: 'Create Staff',
        details: `Registered staff profile: ${newUser.name} with role ${newUser.role}.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(`Registered staff credential profile: ${newUser.name} (${newUser.role}).`, 'success');
      return { success: true };
    } catch (e: any) {
      console.error('[Users] create failed', e);
      return { success: false, error: e.message || 'Error creating user profile' };
    } finally {
      setLoading(false);
    }
  };

  const registerUser = async (usr: Partial<User> & { password?: string }) => {
    setLoading(true);
    const side = createSideClient();
    try {
      const username = (usr.username || '').trim();
      const { data: free, error: freeError } = await supabase.rpc('rx_username_available', { p_username: username });
      if (freeError) throw freeError;
      if (free === false) {
        return { success: false, error: 'Username / Staff ID already taken!' };
      }

      const newUserId = 'usr-' + Date.now();
      const newUser: User = {
        id: newUserId,
        username,
        name: usr.name || '',
        role: usr.role || 'Nurse',
        roles: usr.roles || [usr.role || 'Nurse'],
        approved: false // Pending approval
      };

      // The new account adds its own (not yet approved) profile, then signs out again.
      const { data: signUp, error: signUpError } = await side.auth.signUp({
        email: usernameToEmail(username),
        password: authPassword(usr.password || 'password123'),
      });
      if (signUpError || !signUp.user || !signUp.session) {
        throw new Error(signUpError?.message || 'Could not create the sign-in account');
      }
      const { error } = await side.from('app_users').insert({ id: newUserId, data: newUser, auth_uid: signUp.user.id });
      if (error) throw error;

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: 'system',
        userName: newUser.name,
        userRole: newUser.role,
        action: 'User Registration',
        details: `Submitted online system registration. Pending security approval.`
      };
      await side.from('logs').insert({ id: logId, data: newLog });

      spawnAlert(`Registration request submitted successfully! Pending Admin review.`, 'success');
      return { success: true };
    } catch (e: any) {
      console.error('[Users] registration failed', e);
      return { success: false, error: e.message || 'Error submitting registration request' };
    } finally {
      await side.auth.signOut().catch(() => {});
      setLoading(false);
    }
  };

  const updateUser = async (id: string, usr: Partial<User> & { password?: string }) => {
    setLoading(true);
    try {
      const docRef = doc('users', id);
      const updateData: any = {};
      if (usr.name) updateData.name = usr.name;
      if (usr.role) updateData.role = usr.role;
      if (usr.roles) updateData.roles = usr.roles;
      if (usr.approved !== undefined) updateData.approved = usr.approved;

      if (Object.keys(updateData).length > 0) await updateDoc(docRef, updateData);
      if (usr.password) {
        const { error } = await supabase.rpc('rx_admin_set_password', { p_user_id: id, p_password: authPassword(usr.password) });
        if (error) throw error;
      }

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'admin',
        userName: currentUser?.name || 'Administrator',
        userRole: currentUser?.role || 'Admin',
        action: 'Update Staff',
        details: `Edited staff information for profile: ${usr.name || id}.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(`Updated staff credential profile successfully.`, 'success');
      return { success: true };
    } catch (e: any) {
      console.error('[Users] update failed', e);
      return { success: false, error: e.message || 'Error updating user details' };
    } finally {
      setLoading(false);
    }
  };

  const deleteUser = async (id: string) => {
    if (id === '585982') {
      return { success: false, error: 'Cannot remove default system Administrator!' };
    }
    setLoading(true);
    try {
      const { error } = await supabase.rpc('rx_admin_delete_user', { p_user_id: id });
      if (error) throw error;

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'admin',
        userName: currentUser?.name || 'Administrator',
        userRole: currentUser?.role || 'Admin',
        action: 'Delete Staff',
        details: `Deleted user staff profile id: ${id}.`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert('User staff credential deleted permanently.', 'info');
      return { success: true, deleted: id };
    } catch (e: any) {
      console.error('[Users] delete failed', e);
      return { success: false, error: e.message || 'Error deleting user' };
    } finally {
      setLoading(false);
    }
  };

  const reportOwingMed = async (booking: Booking, drugIds?: string[]) => {
    setLoading(true);
    try {
      const medsToReport = booking.medications
        .filter(m => !drugIds || drugIds.includes(m.drugId))
        .map(m => ({
          drugId: m.drugId,
          drugName: m.drugName,
          stockCode: m.stockCode,
          quantity: m.quantity,
          received: false
        }));

      if (medsToReport.length === 0) {
        return { success: false, error: 'No medications selected for owing report!' };
      }

      const owingId = 'owing-' + Date.now();
      const newOwing: OwingMedication = {
        id: owingId,
        bookingId: booking.id,
        patientName: booking.patientName,
        hn: booking.hn,
        pharmacyLocation: booking.pharmacyLocation || '',
        medications: medsToReport,
        reportedBy: currentUser?.name || 'Pharmacist',
        createdAt: new Date().toISOString(),
        resolved: false
      };

      await setDoc(doc('owing_meds', owingId), newOwing);

      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: currentUser?.id || 'system',
        userName: currentUser?.name || 'Pharmacist',
        userRole: currentUser?.role || 'Pharmacist',
        action: 'Report Owing Medication',
        details: `Pharmacist reported owing medications for booking ${booking.id} (${booking.patientName}).`
      };
      await setDoc(doc('logs', logId), newLog);

      spawnAlert(`Successfully logged owing med report for ${booking.patientName}!`, 'success', booking.id, booking.hn, 'owing');
      return { success: true };
    } catch (e: any) {
      handleDbError(e, OperationType.CREATE, 'owing_meds');
      return { success: false, error: e.message };
    } finally {
      setLoading(false);
    }
  };

  const updatePreparedStatus = async (owingId: string, drugId: string, received: boolean) => {
    try {
      const found = owingMeds.find(om => om.id === owingId);
      if (!found) return;

      const updatedMeds = found.medications.map(m => {
        if (m.drugId === drugId) {
          return { ...m, received };
        }
        return m;
      });

      const allReceived = updatedMeds.every(m => m.received === true);

      await updateDoc(doc('owing_meds', owingId), {
        medications: updatedMeds,
        resolved: allReceived
      });

      if (allReceived) {
        setAlerts((prev) => prev.filter((a) => !(a.bookingId === found.bookingId && a.category === 'owing')));
      }

      spawnAlert(`Updated item preparation status.`, 'success');
    } catch (e) {
      handleDbError(e, OperationType.UPDATE, `owing_meds/${owingId}`);
    }
  };

  const toggleOwingResolved = async (owingId: string, resolved: boolean) => {
    try {
      const found = owingMeds.find(om => om.id === owingId);
      if (!found) return;

      const updatedMeds = found.medications.map(m => ({
        ...m,
        received: resolved
      }));

      await updateDoc(doc('owing_meds', owingId), {
        medications: updatedMeds,
        resolved
      });

      if (resolved) {
        setAlerts((prev) => prev.filter((a) => !(a.bookingId === found.bookingId && a.category === 'owing')));
        const logId = 'log-' + Date.now();
        await setDoc(doc('logs', logId), {
          id: logId,
          timestamp: new Date().toISOString(),
          userId: currentUser?.id || 'system',
          userName: currentUser?.name || 'Pharmacist',
          userRole: currentUser?.role || 'Pharmacist',
          action: 'Complete Owing Medication',
          details: `Completed & closed owing medication case for ${found.patientName} (HN: ${found.hn}, Booking: ${found.bookingId}).`
        });
      }

      spawnAlert(
        resolved
          ? (language === 'TH' ? `ปิดเคสค้างส่งยา ${found.patientName} สำเร็จ! ยุติการแจ้งเตือนคลังยาแล้ว` : `Owing case completed for ${found.patientName}! Stock alert stopped.`)
          : `Owing status set to UNRESOLVED`,
        'success'
      );
    } catch (e) {
      handleDbError(e, OperationType.UPDATE, `owing_meds/${owingId}`);
    }
  };

  const toggleMedicineOwing = async (booking: Booking, targetMed: any, makeOwing: boolean) => {
    try {
      const existingRecord = owingMeds.find(om => om.bookingId === booking.id);
      const drugNameStr = targetMed.drugName || targetMed.name || 'Unknown Medication';
      
      if (makeOwing) {
        if (existingRecord) {
          const updatedMeds = [...existingRecord.medications];
          const medIdx = updatedMeds.findIndex(m => m.drugId === targetMed.drugId);
          if (medIdx >= 0) {
            updatedMeds[medIdx] = { ...updatedMeds[medIdx], received: false };
          } else {
            updatedMeds.push({
              drugId: targetMed.drugId,
              drugName: drugNameStr,
              stockCode: targetMed.stockCode || 'N/A',
              quantity: targetMed.quantity,
              received: false
            });
          }
          
          await setDoc(doc('owing_meds', existingRecord.id), {
            ...existingRecord,
            pharmacyLocation: booking.pharmacyLocation || existingRecord.pharmacyLocation || '',
            medications: updatedMeds,
            resolved: false
          }, { merge: true });
        } else {
          const owingId = 'owing-' + booking.id;
          const newOwing: OwingMedication = {
            id: owingId,
            bookingId: booking.id,
            patientName: booking.patientName,
            hn: booking.hn,
            pharmacyLocation: booking.pharmacyLocation || '',
            medications: [{
              drugId: targetMed.drugId,
              drugName: drugNameStr,
              stockCode: targetMed.stockCode || 'N/A',
              quantity: targetMed.quantity,
              received: false
            }],
            reportedBy: currentUser?.name || 'Pharmacist',
            createdAt: new Date().toISOString(),
            resolved: false
          };
          await setDoc(doc('owing_meds', owingId), newOwing);
        }

        spawnAlert(
          `🚨 OWING MED (ยังไม่ได้รับ): Patient ${booking.patientName} (HN: ${booking.hn}) lacks [${drugNameStr} x${targetMed.quantity}]. ALERT TO CLERK ISSUED!`,
          'info',
          booking.id,
          booking.hn,
          'owing'
        );
      } else {
        if (existingRecord) {
          const updatedMeds = existingRecord.medications.map(m => {
            if (m.drugId === targetMed.drugId) {
              return { ...m, received: true };
            }
            return m;
          });
          
          const allReceived = updatedMeds.every(m => m.received === true);
          
          await setDoc(doc('owing_meds', existingRecord.id), {
            ...existingRecord,
            pharmacyLocation: booking.pharmacyLocation || existingRecord.pharmacyLocation || '',
            medications: updatedMeds,
            resolved: allReceived
          }, { merge: true });

          if (allReceived) {
            setAlerts((prev) => prev.filter((a) => !(a.bookingId === booking.id && a.category === 'owing')));
          }
        }
      }
    } catch (e) {
      const existingRecord = owingMeds.find(om => om.bookingId === booking.id);
      const docId = existingRecord ? existingRecord.id : 'owing-' + booking.id;
      handleDbError(e, makeOwing ? OperationType.CREATE : OperationType.UPDATE, `owing_meds/${docId}`);
    }
  };

  return (
    <AppContext.Provider
      value={{
        currentUser,
        authChecked,
        bookings,
        drugs,
        users,
        logs,
        alerts,
        owingMeds,
        loading,
        language,
        setLanguage,
        setLoading,
        login,
        logout,
        fetchBookings,
        fetchDrugs,
        fetchUsers,
        fetchLogs,
        subscribeAdminFeed,
        createBooking,
        findDuplicateBooking,
        updateBooking,
        deleteBooking,
        verifyPharmacist,
        rejectPharmacistVerification,
        reverifyPharmacist,
        requestCancelBooking,
        approveCancelBooking,
        rejectCancelBooking,
        stockReverifyOrder,
        markBorrowedMedReturned,
        verifyClerk,
        createDrug,
        updateDrug,
        deleteDrug,
        requestDeleteDrug,
        rejectDeleteDrug,
        requestEditDrug,
        approveEditDrug,
        rejectEditDrug,
        createUser,
        registerUser,
        updateUser,
        deleteUser,
        reportOwingMed,
        updatePreparedStatus,
        toggleOwingResolved,
        toggleMedicineOwing,
        clearAlerts,
        spawnAlert,
        selectedPharmacyLocation,
        setSelectedPharmacyLocation,
        soundEnabled,
        setSoundEnabled: handleSetSoundEnabled,
        adminDuplicateCases: currentUser?.role === 'Admin' ? adminDuplicateCases : [],
        addAdminDuplicateCases,
        resolveAdminDuplicateCase,
        clearAdminDuplicateCases,
        importBookingsFromExcel,
        purgeExcelImportedBookings,
        bookingsLiveCutoff,
        ensureBookingsRange,
        loadAllBookings,
        allBookingsLoaded
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

