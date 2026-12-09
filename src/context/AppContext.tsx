import React, { createContext, useContext, useState, useEffect, ReactNode, useRef, useMemo, useCallback } from 'react';
import { User, Drug, Booking, SystemLog, OwingMedication, DuplicateBookingCase, formatDateToDMY, normalizePatientNamePrefix } from '../types';
import { db, auth, OperationType, handleFirestoreError } from '../lib/firebase';
import { collection, doc, getDoc, getDocs, getDocsFromCache, getDocsFromServer, onSnapshot, query, orderBy, limit, where, Timestamp } from 'firebase/firestore';
import { setDoc, updateDoc, deleteDoc, softDeleteBooking, CATALOG_META_ID, bumpCatalogVersion } from '../lib/firestoreWrites';
import { loadLocalBookings, saveLocalBookings } from '../lib/bookingStore';
import { readBackup } from '../lib/supabaseBackup';
import firebaseConfig from '../../firebase-applet-config.json';
import { signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut } from 'firebase/auth';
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
  createBooking: (b: Partial<Booking>) => Promise<{ success: boolean; error?: string; booking?: Booking }>;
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
// Local booking copies are kept per Firestore database.
const bookingsStoreScope = String((firebaseConfig as any).firestoreDatabaseId || (firebaseConfig as any).projectId || 'default');

const toMillis = (v: any): number | undefined => {
  if (v == null) return undefined;
  if (typeof v === 'number') return v;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return isNaN(t) ? undefined : t;
  }
  return undefined;
};

/** Firestore data -> Booking with plain values (updatedAt as epoch ms) safe to keep in IndexedDB. */
const normalizeBooking = (data: any, id: string): Booking => {
  const b = { ...(data || {}), id } as Booking;
  const ms = toMillis((data || {}).updatedAt);
  if (ms === undefined) delete (b as any).updatedAt;
  else b.updatedAt = ms;
  return b;
};

// Drugs catalog is kept in localStorage with the catalog version and the newest drug
// `updatedAt` it has seen. A small version document (drugs/catalog-meta) changes whenever any
// drug changes; a device then reads only the drugs changed since its copy (delta), and drops
// drugs listed as deleted on the version document.
const DRUGS_CACHE_KEY = 'rxnexus_drugs_cache_v3';
const DRUGS_SYNC_MARGIN_MS = 2 * 60 * 1000;

interface DrugsCache {
  items: Drug[];
  version: number | null;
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
      version: typeof parsed.version === 'number' ? parsed.version : null,
      syncMs: typeof parsed.syncMs === 'number' ? parsed.syncMs : 0,
    };
  } catch {
    return null;
  }
};

/** Drug list from the cache formats of earlier versions (display-only fallback). */
const readLegacyDrugsCache = (): Drug[] => {
  for (const key of ['rxnexus_drugs_cache_v2', 'rxnexus_drugs_cache_v1']) {
    try {
      const raw = localStorage.getItem(key);
      const items = raw ? JSON.parse(raw)?.items : null;
      if (Array.isArray(items) && items.length > 0) {
        return items.filter((d: any) => d?.id && d.id !== CATALOG_META_ID && !d.isCatalogMeta);
      }
    } catch {
      // ignore
    }
  }
  return [];
};

const writeDrugsCache = (cache: DrugsCache) => {
  try {
    // Older formats are removed only once a full current copy is saved.
    if (cache.items.length > 0) {
      localStorage.removeItem('rxnexus_drugs_cache_v1');
      localStorage.removeItem('rxnexus_drugs_cache_v2');
    }
    localStorage.setItem(DRUGS_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota errors
  }
};

// Firestore retries quota errors quietly instead of failing, so reads that must come from the
// server use getDocsFromServer, which fails with 'unavailable' when the server does not answer
// (quota used up, or offline). Both are handled the same way: use local data or the backup.
const isQuotaExceededError = (err: unknown): boolean => {
  const code = (err as any)?.code;
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    code === 'resource-exhausted' ||
    code === 'unavailable' ||
    /resource-exhausted|quota exceeded|free daily read units/i.test(msg)
  );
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

  const quotaAlertShownRef = useRef(false);
  const drugsFetchInFlightRef = useRef<Promise<void> | null>(null);

  const notifyQuotaExceeded = useCallback(() => {
    if (quotaAlertShownRef.current) return;
    quotaAlertShownRef.current = true;
    const langPref = localStorage.getItem('rxnexus_lang') || 'TH';
    spawnAlert(
      langPref === 'TH'
        ? '⚠️ โควตาการอ่านข้อมูล Firestore รายวันเต็มชั่วคราว (รีเซ็ตอัตโนมัติ ~15:00 น. ตามเวลาไทย) ระบบยังคงแสดงข้อมูลล่าสุดจากแคชในเครื่อง'
        : '⚠️ Daily Firestore read quota reached (resets around 15:00 ICT). Showing locally cached data.',
      'warning'
    );
  }, []);

  const updateDrugsStateAndCache = useCallback((updater: (prev: Drug[]) => Drug[]) => {
    setDrugs((prev) => {
      const next = updater(prev);
      const cached = readDrugsCache();
      // Keep version/syncMs: the coming version bump makes this device read just the changed drug.
      writeDrugsCache({ items: next, version: cached?.version ?? null, syncMs: cached?.syncMs ?? 0 });
      return next;
    });
  }, []);

  // Empty dummy fetch functions for backward compatibility without breaking existing caller interfaces
  const fetchBookings = async () => {};
  // Latest catalog version and deleted ids seen on drugs/catalog-meta (null = not known yet).
  const catalogVersionRef = useRef<number | null>(null);
  const catalogDeletedIdsRef = useRef<string[]>([]);

  /** Read drugs from Firestore: the whole catalog ('full') or only drugs changed since the cache ('delta'). */
  const syncDrugs = useCallback(async (mode: 'full' | 'delta') => {
    if (drugsFetchInFlightRef.current) return drugsFetchInFlightRef.current;
    const req = (async () => {
      try {
        const cached = readDrugsCache();
        const useDelta = mode === 'delta' && !!cached;
        const byId = new Map<string, Drug>();
        if (useDelta) cached!.items.forEach((d) => byId.set(d.id, d));
        let syncMs = useDelta ? cached!.syncMs : 0;
        let version: number | null = catalogVersionRef.current;
        const q = useDelta
          ? query(collection(db, 'drugs'), where('updatedAt', '>', Timestamp.fromMillis(Math.max(0, syncMs - DRUGS_SYNC_MARGIN_MS))))
          : collection(db, 'drugs');
        const snap = await getDocsFromServer(q);
        snap.forEach((docSnap) => {
          const raw = docSnap.data() as Drug & { isCatalogMeta?: boolean; version?: any; deletedIds?: string[]; updatedAt?: any };
          if (docSnap.id === CATALOG_META_ID || raw.isCatalogMeta) {
            if (version === null) version = toMillis(raw.version) ?? null;
            return;
          }
          const id = docSnap.id || raw.id;
          if (!id) return;
          const ms = toMillis(raw.updatedAt);
          if (ms !== undefined && ms > syncMs) syncMs = ms;
          const drug = { ...raw, id } as Drug;
          if (ms === undefined) delete (drug as any).updatedAt;
          else (drug as any).updatedAt = ms;
          byId.set(id, drug);
        });
        catalogDeletedIdsRef.current.forEach((id) => byId.delete(id));
        const list = Array.from(byId.values());
        setDrugs(list);
        writeDrugsCache({ items: list, version, syncMs });
      } catch (error) {
        if (isQuotaExceededError(error)) {
          notifyQuotaExceeded();
          console.warn('[Drugs] Firestore read quota exceeded, using cached catalog.');
          if (!readDrugsCache()) {
            // No current cache: show the older-format cache from before this version if the
            // browser still has it, else the Supabase backup. Never replace the list with nothing.
            const legacy = readLegacyDrugsCache();
            if (legacy.length > 0) {
              setDrugs((prev) => (prev.length > 0 ? prev : legacy));
            } else {
              const rows = await readBackup('drugs');
              const list = (rows || []).filter((r) => r?.id && r.id !== CATALOG_META_ID && !r.isCatalogMeta) as Drug[];
              if (list.length > 0) setDrugs((prev) => (prev.length > 0 ? prev : list));
            }
          }
        } else {
          console.error('[Drugs] Failed to fetch catalog:', error);
        }
      } finally {
        drugsFetchInFlightRef.current = null;
      }
    })();
    drugsFetchInFlightRef.current = req;
    return req;
  }, [notifyQuotaExceeded]);

  /** force = the Refresh button: re-read the whole catalog. Otherwise use the cache when it is current. */
  const fetchDrugs = useCallback(async (force = false) => {
    if (!currentUser) return;
    const cached = readDrugsCache();
    if (force || !cached) return syncDrugs('full');
    setDrugs(cached.items);
    const known = catalogVersionRef.current;
    if (known !== null && cached.version !== known) return syncDrugs('delta');
  }, [currentUser?.id, syncDrugs]);
  const fetchUsers = async () => {};
  const fetchLogs = async () => {};

  // Connect to Firestore collections in real-time using onSnapshot listeners
  useEffect(() => {
    if (currentUser) {
      // 1. Bookings: show the copy saved on this device at once, then ask Firestore only for
      //    bookings changed since the last change this device saw (delta sync). A new device
      //    reads the live window (BOOKINGS_LIVE_DAYS back + future) once.
      let bookingsCancelled = false;
      let unsubBookingsDelta = () => {};
      let deltaStartedAt = 0;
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

      const startBookingsDelta = () => {
        unsubBookingsDelta();
        deltaStartedAt = Date.now();
        let firstSnapshot = true;
        const since = Timestamp.fromMillis(Math.max(0, lastSyncMs - BOOKINGS_SYNC_MARGIN_MS));
        const qDelta = query(collection(db, 'bookings'), where('updatedAt', '>', since));
        unsubBookingsDelta = onSnapshot(qDelta, (snap) => {
          const put: Booking[] = [];
          const remove: string[] = [];
          let maxSeen = lastSyncMs;
          snap.docChanges().forEach((change) => {
            const id = change.doc.id;
            if (change.type === 'removed') {
              // Our own pending write (server time not known yet) briefly drops out of the query.
              if (snap.metadata.hasPendingWrites) return;
              // Otherwise the booking was hard-deleted or rewritten without updatedAt: check once.
              getDoc(doc(db, 'bookings', id)).then((ds) => {
                if (bookingsCancelled) return;
                if (!ds.exists()) {
                  liveMap.delete(id);
                  void saveLocalBookings(bookingsStoreScope, { remove: [id] });
                } else {
                  const fresh = normalizeBooking(ds.data(), id);
                  liveMap.set(id, fresh);
                  void saveLocalBookings(bookingsStoreScope, { put: [fresh] });
                }
                publishBookings();
              }).catch(() => {});
              return;
            }
            const pending = change.doc.metadata.hasPendingWrites;
            const b = normalizeBooking(change.doc.data({ serverTimestamps: 'estimate' }), id);
            const known = prevVerificationStatusRef.current[id] !== undefined;
            handleBookingChange(b, !firstSnapshot && known ? 'modified' : 'added');
            liveMap.set(id, b);
            if (!pending) {
              put.push(b);
              if (typeof b.updatedAt === 'number' && b.updatedAt > maxSeen) maxSeen = b.updatedAt;
            }
          });
          // Changes that happened while this device was away are applied quietly (like a fresh
          // load); alerts for status changes start once the server has answered.
          if (!snap.metadata.fromCache) firstSnapshot = false;
          publishBookings();
          if (put.length > 0 || remove.length > 0 || maxSeen !== lastSyncMs) {
            lastSyncMs = maxSeen;
            void saveLocalBookings(bookingsStoreScope, { put, remove, lastSyncMs });
          }
        }, (error) => {
          if (isQuotaExceededError(error)) {
            notifyQuotaExceeded();
            return;
          }
          handleFirestoreError(error, OperationType.LIST, 'bookings');
        });
      };

      // A listener that was cut off for more than 30 minutes is billed as a brand-new query.
      // When the tab comes back after a long time, restart it from the last change we saved.
      const onVisibility = () => {
        if (document.visibilityState === 'hidden') {
          hiddenSince = Date.now();
          return;
        }
        if (hiddenSince && Date.now() - hiddenSince > 25 * 60 * 1000 && Date.now() - deltaStartedAt > 25 * 60 * 1000) {
          startBookingsDelta();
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

        if (local.lastSyncMs === null) {
          // First open on this device/browser: read the live window once.
          try {
            const snap = await getDocsFromServer(query(collection(db, 'bookings'), where('dateOfUse', '>=', bookingsLiveCutoff)));
            if (bookingsCancelled) return;
            liveMap.clear();
            let maxSeen = 0;
            const all: Booking[] = [];
            snap.forEach((ds) => {
              const b = normalizeBooking(ds.data(), ds.id);
              all.push(b);
              if (typeof b.updatedAt === 'number' && b.updatedAt > maxSeen) maxSeen = b.updatedAt;
              if (b.deleted) return;
              liveMap.set(b.id, b);
              seedBookingRefs(b);
            });
            lastSyncMs = maxSeen;
            publishBookings();
            await saveLocalBookings(bookingsStoreScope, {
              put: all.filter((b) => !b.deleted),
              remove: stale,
              lastSyncMs,
            });
          } catch (error) {
            if (isQuotaExceededError(error)) {
              notifyQuotaExceeded();
              // Show the Supabase backup (read-only) until the quota resets. Not saved locally,
              // so the next open after the reset reads Firestore as usual.
              const rows = await readBackup('bookings', bookingsLiveCutoff);
              if (rows && !bookingsCancelled) {
                rows.forEach((r) => {
                  if (!r?.id || r.deleted) return;
                  const b = normalizeBooking(r, String(r.id));
                  liveMap.set(b.id, b);
                  seedBookingRefs(b);
                });
                publishBookings();
              }
              return;
            }
            handleFirestoreError(error, OperationType.LIST, 'bookings');
            return;
          }
        } else {
          lastSyncMs = local.lastSyncMs;
          if (stale.length > 0) void saveLocalBookings(bookingsStoreScope, { remove: stale });
        }
        if (!bookingsCancelled) startBookingsDelta();
      })();

      const stopBookings = () => {
        bookingsCancelled = true;
        unsubBookingsDelta();
        document.removeEventListener('visibilitychange', onVisibility);
      };

      // 2. Drug catalog: listen to the one small version document (1 read, plus 1 per catalog
      //    change) and re-read the catalog only when its version differs from the cached copy.
      const unsubCatalog = onSnapshot(doc(db, 'drugs', CATALOG_META_ID), (snap) => {
        if (snap.metadata.hasPendingWrites) return;
        if (!snap.exists()) {
          // First run: create the version document.
          catalogVersionRef.current = null;
          void fetchDrugs(false);
          bumpCatalogVersion();
          return;
        }
        const data = (snap.data() || {}) as any;
        const version = toMillis(data.version) ?? null;
        catalogVersionRef.current = version;
        catalogDeletedIdsRef.current = Array.isArray(data.deletedIds) ? data.deletedIds : [];
        const cached = readDrugsCache();
        if (!cached) {
          void syncDrugs('full');
        } else if (cached.version !== version) {
          void syncDrugs('delta');
        } else {
          setDrugs(cached.items);
        }
      }, (error) => {
        if (isQuotaExceededError(error)) {
          notifyQuotaExceeded();
        } else {
          console.warn('[Drugs] Could not watch catalog version', error);
        }
        void fetchDrugs(false);
      });

      // 3. Real-time User profiles, unresolved owing meds, and recent logs
      let unsubUsers = () => {};
      let unsubLogs = () => {};

      const qOwing = query(collection(db, 'owing_meds'), where('resolved', '==', false));
      const unsubOwing = onSnapshot(qOwing, (snap) => {
        const isClerk = currentUser?.role === 'Pharmacy Stock Clerk' || currentUser?.roles?.includes('Pharmacy Stock Clerk');
        const isAdmin = currentUser?.role === 'Admin' || currentUser?.roles?.includes('Admin');
        const isPharmacist = currentUser?.role === 'Pharmacist' || currentUser?.roles?.includes('Pharmacist');
        const langPref = localStorage.getItem('rxnexus_lang') || 'TH';
        const isThai = langPref === 'TH';

        snap.docChanges().forEach((change) => {
          const om = change.doc.data() as OwingMedication;
          const pendingMeds = (om.medications || []).filter(m => !m.received);
          const pendingCount = om.resolved ? 0 : pendingMeds.length;
          const prevPendingCount = prevOwingUnresolvedRef.current[om.id] ?? 0;
          prevOwingUnresolvedRef.current[om.id] = change.type === 'removed' ? 0 : pendingCount;

          if (change.type === 'removed' || om.resolved || pendingCount === 0) {
            // Stop active owing alerts for this booking immediately
            setAlerts((prev) => prev.filter((a) => !(a.bookingId === om.bookingId && a.category === 'owing')));
            return;
          }

          if (isClerk || isAdmin || isPharmacist) {
            const shouldNotify =
              (change.type === 'added' && Math.abs(Date.now() - new Date(om.createdAt).getTime()) < 60000) ||
              (change.type === 'modified' && pendingCount > prevPendingCount);

            if (shouldNotify) {
              const medsText = pendingMeds.map(m => `${m.drugName} x${m.quantity}`).join(', ');
              const locText = om.pharmacyLocation ? ` [${om.pharmacyLocation}]` : '';
              const alertMsg = isThai
                ? `🚨 รายการยาค้างจ่าย${locText}: ${om.patientName} (HN: ${om.hn}) ขาดยา: ${medsText}`
                : `🚨 OWING MEDS${locText}: ${om.patientName} (HN: ${om.hn}) missing: ${medsText}`;

              spawnAlert(alertMsg, 'info', om.bookingId, om.hn, 'owing');
            }
          }
        });

        const list: OwingMedication[] = [];
        snap.forEach((docSnap) => {
          list.push(docSnap.data() as OwingMedication);
        });
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setOwingMeds(list);
      }, (error) => {
        if (isQuotaExceededError(error)) {
          notifyQuotaExceeded();
          readBackup('owing_meds').then((rows) => {
            if (!rows) return;
            const list = rows.filter((r) => r?.id && r.resolved === false) as OwingMedication[];
            list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
            setOwingMeds((prev) => (prev.length > 0 ? prev : list));
          });
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'owing_meds');
      });

      if (currentUser.role === 'Admin') {
        // Admin always needs to know about registrations waiting for approval (banner):
        // listen to just those, usually 0 documents (1 read).
        const qPending = query(collection(db, 'users'), where('approved', '==', false));
        unsubUsers = onSnapshot(qPending, (snap) => {
          const list: User[] = [];
          snap.forEach((docSnap) => list.push(docSnap.data() as User));
          setPendingUsers(list);
        }, (error) => {
          if (isQuotaExceededError(error)) {
            notifyQuotaExceeded();
            return;
          }
          handleFirestoreError(error, OperationType.LIST, 'users');
        });
      }

      return () => {
        stopBookings();
        unsubCatalog();
        unsubUsers();
        unsubLogs();
        unsubOwing();
      };
    }
  }, [currentUser?.role, currentUser?.id, bookingsLiveCutoff, fetchDrugs, syncDrugs, notifyQuotaExceeded]);

  // ---- Admin data (all users, recent logs): only while a page that shows it is open ----
  const [adminFeedCounts, setAdminFeedCounts] = useState<{ users: number; logs: number }>({ users: 0, logs: 0 });
  const subscribeAdminFeed = useCallback((kind: 'users' | 'logs') => {
    setAdminFeedCounts((prev) => ({ ...prev, [kind]: prev[kind] + 1 }));
    return () => setAdminFeedCounts((prev) => ({ ...prev, [kind]: Math.max(0, prev[kind] - 1) }));
  }, []);
  const wantUsers = currentUser?.role === 'Admin' && adminFeedCounts.users > 0;
  const wantLogs = currentUser?.role === 'Admin' && adminFeedCounts.logs > 0;

  useEffect(() => {
    if (!wantUsers) {
      setAllUsers(null);
      return;
    }
    const unsub = onSnapshot(query(collection(db, 'users')), (snap) => {
      const list: User[] = [];
      snap.forEach((docSnap) => list.push(docSnap.data() as User));
      setAllUsers(list);
    }, (error) => {
      if (isQuotaExceededError(error)) {
        notifyQuotaExceeded();
        return;
      }
      handleFirestoreError(error, OperationType.LIST, 'users');
    });
    return () => unsub();
  }, [wantUsers, currentUser?.id, notifyQuotaExceeded]);

  useEffect(() => {
    if (!wantLogs) return;
    // Logs grow forever; only the most recent entries are read.
    const qLogs = query(collection(db, 'logs'), orderBy('timestamp', 'desc'), limit(LOGS_LISTEN_LIMIT));
    const unsub = onSnapshot(qLogs, (snap) => {
      const list: SystemLog[] = [];
      snap.forEach((docSnap) => list.push(docSnap.data() as SystemLog));
      list.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      setLogs(list);
    }, (error) => {
      if (isQuotaExceededError(error)) {
        notifyQuotaExceeded();
        return;
      }
      handleFirestoreError(error, OperationType.LIST, 'logs');
    });
    return () => unsub();
  }, [wantLogs, currentUser?.id, notifyQuotaExceeded]);

  // ---- On-demand loading of bookings older than the live window ----
  // Each group is read once per session. Later edits to these bookings still arrive through
  // the "changed since" sync above, and live data wins when the two are merged.
  const listenOlderBookings = useCallback((key: string, q: ReturnType<typeof query>) => {
    if (olderListenersRef.current.has(key)) return false;
    let cancelled = false;
    olderListenersRef.current.set(key, () => { cancelled = true; });
    getDocsFromServer(q).then((snap) => {
      if (cancelled) return;
      const list: Booking[] = [];
      snap.forEach((docSnap) => list.push(normalizeBooking(docSnap.data(), docSnap.id)));
      setOlderBookingGroups((prev) => ({ ...prev, [key]: list }));
      if (key === 'all') setAllBookingsLoaded(true);
    }).catch((error) => {
      if (isQuotaExceededError(error)) {
        notifyQuotaExceeded();
      } else {
        console.warn(`[Bookings] Could not load older bookings (${key})`, error);
      }
      olderListenersRef.current.delete(key);
      if (key === 'all') setAllBookingsLoaded(false);
    });
    return true;
  }, [notifyQuotaExceeded]);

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
        listenOlderBookings(
          `month:${monthStart}`,
          query(collection(db, 'bookings'), where('dateOfUse', '>=', monthStart), where('dateOfUse', '<', upper))
        );
      }
      y = nextY;
      m = nextM;
      guard++;
    }
  }, [currentUser?.id, bookingsLiveCutoff, listenOlderBookings]);

  const loadAllBookings = useCallback(() => {
    if (!currentUser) return;
    if (listenOlderBookings('all', query(collection(db, 'bookings'), where('dateOfUse', '<', bookingsLiveCutoff)))) {
      // The full listener covers everything; drop the smaller ones.
      Array.from(olderListenersRef.current.keys()).forEach((key) => {
        if (key !== 'all') dropOlderBookings(key);
      });
    }
  }, [currentUser?.id, bookingsLiveCutoff, listenOlderBookings, dropOlderBookings]);

  // Bookings that still have unresolved owing medicines must stay visible even when they are
  // older than the live window: read just those booking documents, once each.
  useEffect(() => {
    if (!currentUser) return;
    const loadedIds = new Set(bookings.map((b) => b.id));
    owingMeds.forEach((om) => {
      if (om.resolved || !om.bookingId || loadedIds.has(om.bookingId)) return;
      const key = `id:${om.bookingId}`;
      if (olderListenersRef.current.has(key)) return;
      let cancelled = false;
      olderListenersRef.current.set(key, () => { cancelled = true; });
      getDoc(doc(db, 'bookings', om.bookingId)).then((snap) => {
        if (cancelled) return;
        setOlderBookingGroups((prev) => ({
          ...prev,
          [key]: snap.exists() ? [normalizeBooking(snap.data(), snap.id)] : []
        }));
      }).catch((error) => {
        console.warn(`[Bookings] Could not load booking ${om.bookingId}`, error);
      });
    });
  }, [owingMeds, bookings, currentUser?.id]);

  // Stop all on-demand listeners when the user logs out or changes.
  useEffect(() => {
    const listeners = olderListenersRef.current;
    return () => {
      listeners.forEach((unsub) => unsub());
      listeners.clear();
      setOlderBookingGroups({});
      setAllBookingsLoaded(false);
    };
  }, [currentUser?.id]);

  // Handle clinic staff secure authentication using Firestore and Firebase Auth
  const login = async (username: string, password: string) => {
    setLoading(true);
    try {
      // Check user authentication record in Firestore collection first.
      // Query by exact username first (reads only the matching document);
      // fall back to a full scan only when that finds nothing, e.g. different letter case.
      const usersRef = collection(db, 'users');
      let matchedUser: User | null = null;
      const matchUser = (u: User) =>
        u.username.trim().toLowerCase() === username.trim().toLowerCase() && u.password === password;

      // When the daily read quota is used up, fall back to the copy of the user record that
      // this device kept from an earlier login (Firestore local cache).
      let quotaHit = false;
      const readUsers = async (q: ReturnType<typeof query> | typeof usersRef) => {
        try {
          return await getDocsFromServer(q);
        } catch (err) {
          if (!isQuotaExceededError(err)) throw err;
          quotaHit = true;
          notifyQuotaExceeded();
          return await getDocsFromCache(q);
        }
      };
      const exactSnap = await readUsers(query(usersRef, where('username', '==', username.trim())));
      exactSnap.forEach((docSnap) => {
        const u = docSnap.data() as User;
        if (matchUser(u)) matchedUser = u;
      });

      if (!matchedUser) {
        const snap = await readUsers(usersRef);
        snap.forEach((docSnap) => {
          const u = docSnap.data() as User;
          if (matchUser(u)) matchedUser = u;
        });
      }

      if (!matchedUser && quotaHit) {
        // Read quota used up and this device has no copy of the user: check the password with
        // Firebase Auth (no Firestore reads) and take the profile from the Supabase backup.
        try {
          const email = `${username.trim().toLowerCase()}@rxnexus.com`;
          await signInWithEmailAndPassword(auth, email, password);
          const rows = await readBackup('users');
          const profile = rows?.find((u) => (u.username || '').trim().toLowerCase() === username.trim().toLowerCase());
          if (profile) matchedUser = profile as User;
        } catch (authErr) {
          console.warn('[Login] Backup sign-in failed', authErr);
        }
      }

      if (!matchedUser) {
        return {
          success: false,
          error: quotaHit
            ? (language === 'TH'
              ? 'โควตาการอ่านข้อมูลวันนี้เต็ม และไม่สามารถยืนยันผู้ใช้จากข้อมูลสำรองได้ กรุณาลองใหม่หลัง 15:00 น. หรือใช้เครื่องที่เคยเข้าสู่ระบบแล้ว'
              : 'Daily read quota is used up and the backup sign-in failed. Try after 15:00 ICT or use a device that has signed in before.')
            : 'Invalid User ID / Username or Password!'
        };
      }

      if ((matchedUser as User).approved === false) {
        return {
          success: false,
          error: language === 'TH'
            ? 'บัญชีผู้ใช้นี้อยู่ระหว่างรอการอนุมัติการลงทะเบียนจาก Admin กรุณาติดต่อผู้ดูแลระบบ'
            : 'Your registration request is pending Admin approval. Please contact your system administrator.'
        };
      }

      // Optional Firebase Auth linkage via virtual email (non-blocking if provider is disabled or network-restricted)
      const virtualEmail = `${username.trim().toLowerCase()}@rxnexus.com`;
      const runOptionalAuthSync = async () => {
        try {
          await signInWithEmailAndPassword(auth, virtualEmail, password);
        } catch (authError: any) {
          if (authError?.code === 'auth/user-not-found' || authError?.code === 'auth/invalid-credential') {
            try {
              await createUserWithEmailAndPassword(auth, virtualEmail, password);
            } catch (createError: any) {
              console.warn('[Firebase Auth Warn] Optional Auth account sync skipped:', createError?.code || createError?.message);
            }
          } else {
            console.warn('[Firebase Auth Warn] Optional Auth sign-in skipped, continuing with Firestore-verified session:', authError?.code || authError?.message);
          }
        }
      };

      await Promise.race([
        runOptionalAuthSync(),
        new Promise<void>((resolve) => setTimeout(resolve, 4000))
      ]);

      setCurrentUser(matchedUser);
      localStorage.setItem('rxnexus_user', JSON.stringify(matchedUser));
      spawnAlert(`Welcome back, ${(matchedUser as User).name}!`, 'success');

      // Log login event to Firestore system action trail
      const logId = 'log-' + Date.now();
      const newLog: SystemLog = {
        id: logId,
        timestamp: new Date().toISOString(),
        userId: (matchedUser as User).id,
        userName: (matchedUser as User).name,
        userRole: (matchedUser as User).role,
        action: 'User Login',
        details: 'User logged in securely via clinical Firebase Authentication.'
      };
      // Try to write log; if Firebase rules allow, write to history
      try {
        await setDoc(doc(db, 'logs', logId), newLog);
      } catch (logErr) {
        console.warn('Logging skipped. Logs collection is secured.', logErr);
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
      await signOut(auth);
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
  const createBooking = async (b: Partial<Booking>) => {
    setLoading(true);
    try {
      const today = new Date().toISOString().split('T')[0];
      const todayStr = today.replace(/-/g, '');
      
      // Find the maximum existing sequence suffix for today's bookings
      const todayBookings = bookings.filter(x => x.bookingDate === today);
      let maxSeq = 0;
      todayBookings.forEach(x => {
        const parts = x.id.split('-');
        if (parts.length >= 3) {
          const seq = parseInt(parts[2], 10);
          if (!isNaN(seq) && seq > maxSeq) {
            maxSeq = seq;
          }
        }
      });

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
        createdAt: new Date().toISOString()
      };

      await setDoc(doc(db, 'bookings', bookingId), newBooking);

      // Auto-resolve any unreturned borrow records across existing bookings matching this HN + booked drugs
      const normalizedTargetHn = (newBooking.hn || '').replace(/\D/g, '');
      const bookedDrugIds = new Set((newBooking.medications || []).map(m => m.drugId));
      let autoReturnedCount = 0;
      if (normalizedTargetHn && bookedDrugIds.size > 0) {
        for (const srcBooking of bookings) {
          if (!srcBooking.borrowInfo || srcBooking.borrowInfo.length === 0) continue;
          let modified = false;
          const updatedBorrowInfo = srcBooking.borrowInfo.map((bi) => {
            const normalizedDonorHn = (bi.borrowedFromHn || '').replace(/\D/g, '');
            if (!bi.returned && normalizedDonorHn === normalizedTargetHn && bookedDrugIds.has(bi.borrowedDrugId)) {
              modified = true;
              autoReturnedCount++;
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
            await updateDoc(doc(db, 'bookings', srcBooking.id), { borrowInfo: updatedBorrowInfo });
          }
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `บันทึกรายการจองยาสำเร็จ: เลขที่ใบจอง ${bookingId} สำหรับคนไข้ ${newBooking.patientName}!${autoReturnedCount > 0 ? ` (ตัดยอดคืนยายืมอัตโนมัติ ${autoReturnedCount} รายการ)` : ''}`
          : `Successfully booked medication order: ${bookingId} for ${newBooking.patientName}!${autoReturnedCount > 0 ? ` (Auto-resolved ${autoReturnedCount} borrowed item(s))` : ''}`,
        'success'
      );
      return { success: true, booking: newBooking };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.CREATE, 'bookings');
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
      const today = new Date().toISOString().split('T')[0];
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

        await setDoc(doc(db, 'bookings', bookingId), newBooking);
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `นำเข้าข้อมูลจาก Excel สำเร็จจำนวน ${importedCount} รายการ (ข้อมูลเดิมในระบบปลอดภัย 100%)`
          : `Successfully imported ${importedCount} booking(s) from Excel!`,
        'success'
      );

      return { success: true, importedCount };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.CREATE, 'bookings');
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
            await deleteDoc(doc(db, 'owing_meds', ow.id));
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
      await setDoc(doc(db, 'logs', logId), {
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
      handleFirestoreError(e, OperationType.DELETE, 'bookings');
      return { success: false, deletedCount: 0, error: e.message || 'Error purging Excel bookings' };
    } finally {
      setLoading(false);
    }
  };

  const updateBooking = async (id: string, b: Partial<Booking>) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'bookings', id);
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `อัปเดตข้อมูลใบจอง ${id} เรียบร้อยแล้ว`
          : `Booking order ${id} updated systematically.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.UPDATE, `bookings/${id}`);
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ลบประวัติการจองยาของหมายเลข ${id} ออกจากระบบถาวรแล้ว`
          : `Medication booking record ${id} was permanently removed.`,
        'info'
      );
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.DELETE, `bookings/${id}`);
      return { success: false, error: e.message || 'Error removing booking' };
    } finally {
      setLoading(false);
    }
  };

  const verifyPharmacist = async (id: string, phLocation?: string, phName?: string) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'bookings', id);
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
        // Dot notation or partial update for nested object
        if (booking?.staff) {
          updateData.staff = {
            ...booking.staff,
            pharmacist: phName
          };
        } else {
          updateData['staff.pharmacist'] = phName;
        }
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ทบทวนและตรวจสอบใบสั่งยาเลขที่ ${id} สำเร็จ!`
          : `Pharmacist Verified order ${id} successfully!`,
        'success'
      );
      return true;
    } catch (e: any) {
      handleFirestoreError(e, OperationType.UPDATE, `bookings/${id}`);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const rejectPharmacistVerification = async (id: string, reason: string, note?: string) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'bookings', id);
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
      await setDoc(doc(db, 'logs', logId), newLog);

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
      handleFirestoreError(e, OperationType.UPDATE, `bookings/${id}`);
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
      const docRef = doc(db, 'bookings', id);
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
      await setDoc(doc(db, 'logs', logId), newLog);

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
      handleFirestoreError(e, OperationType.UPDATE, `bookings/${id}`);
      return { success: false, error: e.message || 'Error submitting cancellation' };
    } finally {
      setLoading(false);
    }
  };

  const approveCancelBooking = async (id: string) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'bookings', id);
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
      await setDoc(doc(db, 'logs', logId), newLog);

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
      handleFirestoreError(e, OperationType.UPDATE, `bookings/${id}`);
      return { success: false, error: e.message || 'Error approving cancellation' };
    } finally {
      setLoading(false);
    }
  };

  const rejectCancelBooking = async (id: string, reviewNote?: string) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'bookings', id);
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
      handleFirestoreError(e, OperationType.UPDATE, `bookings/${id}`);
      return { success: false, error: e.message || 'Error rejecting cancellation' };
    } finally {
      setLoading(false);
    }
  };

  const stockReverifyOrder = async (id: string, approved: boolean, notes?: string, rejectionReason?: string) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'bookings', id);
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
        updateData['pharmacistVerification.resubmittedAt'] = new Date().toISOString();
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
      await setDoc(doc(db, 'logs', logId), newLog);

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
      handleFirestoreError(e, OperationType.UPDATE, `bookings/${id}`);
      return { success: false, error: e.message || 'Error in stock reverify' };
    } finally {
      setLoading(false);
    }
  };

  const markBorrowedMedReturned = async (bookingId: string, borrowedIndex: number, returnBookingId?: string) => {
    try {
      const docRef = doc(db, 'bookings', bookingId);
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
      handleFirestoreError(e, OperationType.UPDATE, `bookings/${bookingId}`);
    }
  };

  const verifyClerk = async (id: string, operatorName?: string, notes?: string) => {
    setLoading(true);
    try {
      const booking = bookings.find((b) => b.id === id);
      if (!booking) {
        throw new Error('Booking not found');
      }

      const docRef = doc(db, 'bookings', id);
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(successMsg, 'success', id, booking.hn);
      return true;
    } catch (e: any) {
      handleFirestoreError(e, OperationType.UPDATE, `bookings/${id}`);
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

      await setDoc(doc(db, 'drugs', drugId), newDrug);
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `เพิ่มเวชภัณฑ์ยาใหม่เข้าคลังสำเร็จ: ${newDrug.name}`
          : `Added medication catalog line: ${newDrug.name}.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.CREATE, 'drugs');
      return { success: false, error: e.message || 'Error adding drug' };
    } finally {
      setLoading(false);
    }
  };

  const updateDrug = async (id: string, d: Partial<Drug>) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'drugs', id);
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `อัปเดตข้อมูลเวชภัณฑ์ยาเรียบร้อยแล้ว`
          : `Updated drug properties successfully.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.UPDATE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error updating drug' };
    } finally {
      setLoading(false);
    }
  };

  const deleteDrug = async (id: string) => {
    setLoading(true);
    try {
      await deleteDoc(doc(db, 'drugs', id));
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ลบเวชภัณฑ์ยาออกจากระบบคลังข้อมูลเรียบร้อยแล้ว`
          : 'Drug item was removed from system indexing ledger.',
        'info'
      );
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.DELETE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error deleting drug' };
    } finally {
      setLoading(false);
    }
  };

  const requestDeleteDrug = async (id: string, reason: string) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'drugs', id);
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ยื่นส่งคำร้องขอลบเวชภัณฑ์สำเร็จ รอผู้ดูแลอนุมัติ`
          : `Submitted drug deletion request. Awaiting Admin approval.`,
        'info'
      );
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.UPDATE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error submitting deletion request' };
    } finally {
      setLoading(false);
    }
  };

  const rejectDeleteDrug = async (id: string) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'drugs', id);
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ปฏิเสธคำขอลบเวชภัณฑ์ เก็บรายการยาไว้ในระบบตามเดิม`
          : `Rejected drug deletion request. Item is retained.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.UPDATE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error rejecting deletion request' };
    } finally {
      setLoading(false);
    }
  };

  const requestEditDrug = async (id: string, d: Partial<Drug>) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'drugs', id);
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ยื่นส่งคำร้องขอแก้ไขข้อมูลเวชภัณฑ์สำเร็จ รอผู้ดูแลอนุมัติ`
          : `Submitted drug modification request. Awaiting Admin approval.`,
        'info'
      );
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.UPDATE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error submitting modification request' };
    } finally {
      setLoading(false);
    }
  };

  const approveEditDrug = async (id: string) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'drugs', id);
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `อนุมัติคำขอแก้ไขข้อมูลเวชภัณฑ์และปรับใช้ข้อมูลใหม่เรียบร้อยแล้ว!`
          : `Approved drug modification. New parameters applied.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.UPDATE, `drugs/${id}`);
      return { success: false, error: e.message || 'Error approving drug edit' };
    } finally {
      setLoading(false);
    }
  };

  const rejectEditDrug = async (id: string) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'drugs', id);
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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(
        language === 'TH'
          ? `ปฏิเสธคำขอแก้ไขข้อมูลเวชภัณฑ์ เก็บรักษาข้อมูลเดิมไว้`
          : `Rejected drug edit request. Original parameters preserved.`,
        'success'
      );
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.UPDATE, `drugs/${id}`);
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
      const newUser: User = {
        id: newUserId,
        username: usr.username || '',
        name: usr.name || '',
        role: usr.role || 'Nurse',
        roles: usr.roles || [usr.role || 'Nurse'],
        password: usr.password || 'password123',
        approved: true // Admin created is auto-approved
      };

      await setDoc(doc(db, 'users', newUserId), newUser);

      // Create linked Firebase Authentication credentials
      const virtualEmail = `${newUser.username.trim().toLowerCase()}@rxnexus.com`;
      try {
        await createUserWithEmailAndPassword(auth, virtualEmail, newUser.password || 'password123');
      } catch (authErr) {
        console.warn('Firebase Auth user already created or creation warning:', authErr);
      }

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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(`Registered staff credential profile: ${newUser.name} (${newUser.role}).`, 'success');
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.CREATE, 'users');
      return { success: false, error: e.message || 'Error creating user profile' };
    } finally {
      setLoading(false);
    }
  };

  const registerUser = async (usr: Partial<User> & { password?: string }) => {
    setLoading(true);
    try {
      // Registration is rare and must catch names that differ only in letter case,
      // so this still scans the (small) users collection once.
      const usersRef = collection(db, 'users');
      let exists = false;
      const snap = await getDocs(usersRef);
      snap.forEach((docSnap) => {
        const u = docSnap.data() as User;
        if (u.username.trim().toLowerCase() === usr.username?.trim().toLowerCase()) {
          exists = true;
        }
      });

      if (exists) {
        return { success: false, error: 'Username / Staff ID already taken!' };
      }

      const newUserId = 'usr-' + Date.now();
      const newUser: User = {
        id: newUserId,
        username: usr.username || '',
        name: usr.name || '',
        role: usr.role || 'Nurse',
        roles: usr.roles || [usr.role || 'Nurse'],
        password: usr.password || 'password123',
        approved: false // Pending approval
      };

      await setDoc(doc(db, 'users', newUserId), newUser);

      // Create linked Firebase Authentication credentials
      const virtualEmail = `${newUser.username.trim().toLowerCase()}@rxnexus.com`;
      try {
        await createUserWithEmailAndPassword(auth, virtualEmail, newUser.password || 'password123');
      } catch (authErr) {
        console.warn('Firebase Auth user already created (warning):', authErr);
      }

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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(`Registration request submitted successfully! Pending Admin review.`, 'success');
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.CREATE, 'users');
      return { success: false, error: e.message || 'Error submitting registration request' };
    } finally {
      setLoading(false);
    }
  };

  const updateUser = async (id: string, usr: Partial<User> & { password?: string }) => {
    setLoading(true);
    try {
      const docRef = doc(db, 'users', id);
      const updateData: any = {};
      if (usr.name) updateData.name = usr.name;
      if (usr.role) updateData.role = usr.role;
      if (usr.roles) updateData.roles = usr.roles;
      if (usr.password) updateData.password = usr.password;
      if (usr.approved !== undefined) updateData.approved = usr.approved;

      await updateDoc(docRef, updateData);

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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(`Updated staff credential profile successfully.`, 'success');
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.UPDATE, `users/${id}`);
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
      await deleteDoc(doc(db, 'users', id));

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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert('User staff credential deleted permanently.', 'info');
      return { success: true, deleted: id };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.DELETE, `users/${id}`);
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

      await setDoc(doc(db, 'owing_meds', owingId), newOwing);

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
      await setDoc(doc(db, 'logs', logId), newLog);

      spawnAlert(`Successfully logged owing med report for ${booking.patientName}!`, 'success', booking.id, booking.hn, 'owing');
      return { success: true };
    } catch (e: any) {
      handleFirestoreError(e, OperationType.CREATE, 'owing_meds');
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

      await updateDoc(doc(db, 'owing_meds', owingId), {
        medications: updatedMeds,
        resolved: allReceived
      });

      if (allReceived) {
        setAlerts((prev) => prev.filter((a) => !(a.bookingId === found.bookingId && a.category === 'owing')));
      }

      spawnAlert(`Updated item preparation status.`, 'success');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `owing_meds/${owingId}`);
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

      await updateDoc(doc(db, 'owing_meds', owingId), {
        medications: updatedMeds,
        resolved
      });

      if (resolved) {
        setAlerts((prev) => prev.filter((a) => !(a.bookingId === found.bookingId && a.category === 'owing')));
        const logId = 'log-' + Date.now();
        await setDoc(doc(db, 'logs', logId), {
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
      handleFirestoreError(e, OperationType.UPDATE, `owing_meds/${owingId}`);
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
          
          await setDoc(doc(db, 'owing_meds', existingRecord.id), {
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
          await setDoc(doc(db, 'owing_meds', owingId), newOwing);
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
          
          await setDoc(doc(db, 'owing_meds', existingRecord.id), {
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
      handleFirestoreError(e, makeOwing ? OperationType.CREATE : OperationType.UPDATE, `owing_meds/${docId}`);
    }
  };

  return (
    <AppContext.Provider
      value={{
        currentUser,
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

