export type UserRole = 'Admin' | 'Pharmacist' | 'Pharmacist Assistant' | 'Nurse' | 'Doctor' | 'Pharmacy Stock Clerk';

export interface User {
  id: string; // e.g., "585982"
  username: string; // For login
  name: string;
  role: UserRole;
  roles?: UserRole[];
  password?: string;
  approved?: boolean;
}

export interface DrugPrices {
  employee: number;
  opd: number;
  ipd: number;
  it: number;
}

export interface Drug {
  id: string;
  name: string;
  type: 'General' | 'Oncology';
  stockCode: string;
  prices: DrugPrices;
  deleteRequested?: boolean;
  deleteReason?: string;
  deleteRequestedBy?: string;
  deleteRequestedAt?: string;
  editRequested?: boolean;
  editRequestedBy?: string;
  editRequestedAt?: string;
  editRequest?: {
    name: string;
    type: 'General' | 'Oncology';
    stockCode: string;
    prices: DrugPrices;
  };
}

export interface BookingMedication {
  drugId: string;
  drugName: string;
  stockCode: string;
  quantity: number;
  priceType: 'employee' | 'opd' | 'ipd' | 'it';
  unitPrice: number;
  totalPrice: number;
}

export interface BookingStaff {
  doctor: string;
  nurse: string;
  pharmacist: string;
  creatorId: string;
  creatorName: string;
}

export interface Verification {
  status: 'Pending' | 'Accepted' | 'Verified' | 'Ready-to-use' | 'Rejected';
  verifiedBy: string;
  verifiedAt: string;
  orderedBy?: string;
  orderedAt?: string;
  orderNote?: string;
  arrivalNote?: string;
  rejectionReason?: string;
  rejectionNote?: string;
  rejectedBy?: string;
  rejectedAt?: string;
  reverifyRequested?: boolean;
  resubmittedAt?: string;
  resubmittedBy?: string;
}

export interface BookingHoldStatus {
  isHeld: boolean;
  reason: string;
  notifyingNurse: string;
  heldAt: string;
  unholdReason?: string;
  unholdNurse?: string;
  unheldAt?: string;
}

export interface BookingRolloverStatus {
  originalDateOfUse: string;
  newDateOfUse: string;
  reason: string;
  notifyingNurse: string;
  rolledOverAt: string;
  pharmacistAlertRead?: boolean;
  clerkAlertRead?: boolean;
}

export interface BookingCancelStatus {
  isRequested: boolean;
  reason: string;
  requestedByName: string; // custom signature name (ไม่อิงตาม user)
  requestedAt: string;
  approved: boolean;
  rejected?: boolean;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
}

export interface StockVerification {
  status: 'Pending' | 'Verified' | 'Rejected';
  verifiedBy?: string;
  verifiedAt?: string;
  notes?: string;
  rejectionReason?: string;
}

export interface BorrowedMedicationInfo {
  isBorrowed?: boolean;
  borrowedFromHn: string;
  borrowedFromPatientName?: string;
  borrowedDrugId: string;
  borrowedDrugName: string;
  quantity: number;
  borrowedByStaff?: string;
  borrowedBy?: string;
  borrowedAt: string;
  returned: boolean;
  returnBookingId?: string;
  returnedAt?: string;
  returnedBy?: string;
}

export interface BookingReturnFor {
  borrowerBookingId: string; // booking of the patient who borrowed the medicine
  borrowerHn?: string;
  drugIds?: string[];
}

export interface Booking {
  id: string; // e.g., "RXN-20260520-001"
  bookingDate: string; // YYYY-MM-DD
  hn: string; // Auto-format "xx-xx-xxxxxx"
  patientName: string;
  dateOfUse: string; // YYYY-MM-DD
  department: string;
  pharmacyLocation?: string;
  mode: 'General' | 'Oncology';
  medications: BookingMedication[];
  totalAmount: number;
  prescriptionImage: string; // Firebase Storage URL or compressed JPEG base64
  /** Server time of the last write, as epoch ms in the app (Firestore Timestamp in the database). */
  updatedAt?: number;
  /** Soft delete: hidden everywhere in the app, kept in the database. */
  deleted?: boolean;
  deletedAt?: string;
  deletedBy?: string;
  imageClearedAt?: string;
  imageClearedBy?: string;
  regimen?: string;
  note?: string;
  staff: BookingStaff;
  pharmacistVerification: Verification;
  clerkVerification: Verification;
  medicineReceived?: boolean;
  pdfPrinted?: boolean;
  stickerPrinted?: boolean;
  createdAt: string;
  holdStatus?: BookingHoldStatus;
  rolloverStatus?: BookingRolloverStatus;
  cancelStatus?: BookingCancelStatus;
  stockVerification?: StockVerification;
  borrowInfo?: BorrowedMedicationInfo[];
  // Set when this booking replaces medicine that another patient borrowed from this HN
  returnFor?: BookingReturnFor;
  importSource?: 'excel' | 'manual';
  // Set when patient, date or medicine is edited after the pharmacist verified or the clerk acted
  editNotice?: BookingEditNotice;
}

export interface BookingEditNotice {
  at: string;
  by: string;
  changes: string[];
  clerkStatusAtEdit?: string;
  acknowledgedBy?: string;
  acknowledgedAt?: string;
}

export interface SystemLog {
  id: string;
  timestamp: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  action: string;
  details: string;
}

export interface DBState {
  users: User[];
  drugs: Drug[];
  bookings: Booking[];
  logs: SystemLog[];
}

export interface OwingMedication {
  id: string;
  bookingId: string;
  patientName: string;
  hn: string;
  pharmacyLocation?: string;
  medications: Array<{
    drugId: string;
    drugName: string;
    stockCode: string;
    quantity: number;
    received: boolean;
  }>;
  reportedBy: string;
  createdAt: string;
  resolved: boolean;
}

/**
 * Calendar date (YYYY-MM-DD) in hospital time (Asia/Bangkok).
 * Do not use toISOString() for this: that is UTC, so before 07:00 it gives yesterday.
 */
export function toLocalIsoDate(d: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  } catch {
    const t = new Date(d.getTime() + 7 * 60 * 60 * 1000);
    return t.toISOString().slice(0, 10);
  }
}

export function formatDateToDMY(dateStr: string): string {
  if (!dateStr) return '';
  // If already formatted as DD-MM-YYYY, return as is
  if (dateStr.includes('-') && dateStr.split('-')[0].length === 2) {
    return dateStr;
  }
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    const [year, month, day] = parts;
    return `${day}-${month}-${year}`;
  }
  return dateStr;
}

export interface DuplicateBookingCase {
  id: string;
  detectedAt: string;
  sourceFileName: string;
  rowNumber: number;
  reason: string;
  existingBookingId: string;
  existingPatientName: string;
  existingHn: string;
  existingDateOfUse: string;
  existingMedicationsSummary: string;
  existingStatusSummary: string;
  incomingBooking: Omit<Booking, 'id' | 'createdAt'>;
  incomingCompleteStatus: string;
}

export function normalizePatientNamePrefix(name: string): string {
  const trimmed = String(name || '').trim();
  if (!trimmed) return '';
  return trimmed
    .replace(/^เด็กหญิง/, 'ด.ญ.')
    .replace(/^ดญ\.?/, 'ด.ญ.')
    .replace(/^ด\.ญ(?=\s|$)/, 'ด.ญ.');
}

export function normalizePatientNameForMatch(name: string): string {
  // Ignore spaces and dots, so "Mrs Lianne Elisabeth" finds "MRS.LIANNEELISABETH"
  return normalizePatientNamePrefix(name)
    .toLowerCase()
    .replace(/[\s.]+/g, '');
}
