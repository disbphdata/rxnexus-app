import { Booking, toLocalIsoDate } from '../types';

export type BorrowTagKind = 'borrowed' | 'return' | 'lent';
export interface BorrowTag {
  kind: BorrowTagKind;
  text: string;
}

const digits = (s?: string) => (s || '').replace(/\D/g, '');
const LEGACY_RETURN_NOTE = '[จองยาคืนสำหรับ HN';

export function isReturnBooking(b: Booking): boolean {
  return !!b.returnFor || (b.note || '').includes(LEGACY_RETURN_NOTE);
}

function isoDay(ts?: string): string {
  if (!ts) return '';
  const d = new Date(ts);
  return isNaN(d.getTime()) ? '' : toLocalIsoDate(d);
}

/**
 * Borrow-related labels for one medicine line of a booking:
 * - borrowed: this patient used medicine borrowed from another HN
 * - return:   this booking replaces medicine another patient borrowed from this HN
 * - lent:     this booking's medicine was borrowed by another patient
 */
export function getLineBorrowTags(b: Booking, drugId: string, all: Booking[], language: string): BorrowTag[] {
  const th = language === 'TH';
  const tags: BorrowTag[] = [];

  (b.borrowInfo || [])
    .filter((bi) => bi.borrowedDrugId === drugId)
    .forEach((bi) => {
      tags.push({
        kind: 'borrowed',
        text: th
          ? `🤝 ยืมยาจาก HN ${bi.borrowedFromHn} มาแล้ว x${bi.quantity}`
          : `🤝 Borrowed x${bi.quantity} from HN ${bi.borrowedFromHn}`
      });
    });

  if (isReturnBooking(b)) {
    const rf = b.returnFor;
    const appliesToLine = !rf?.drugIds || rf.drugIds.length === 0 || rf.drugIds.includes(drugId);
    if (appliesToLine) {
      const borrowerHn = rf?.borrowerHn || (rf ? all.find((x) => x.id === rf.borrowerBookingId)?.hn : '') || '';
      tags.push({
        kind: 'return',
        text: th
          ? `🔄 จองคืน (ทดแทนยาที่${borrowerHn ? ` HN ${borrowerHn} ` : 'คนไข้อื่น'}ยืมไป)`
          : `🔄 Return booking (replaces medicine borrowed${borrowerHn ? ` by HN ${borrowerHn}` : ''})`
      });
    }
  } else {
    const hn = digits(b.hn);
    if (hn) {
      all.forEach((other) => {
        if (other.id === b.id || !other.borrowInfo) return;
        other.borrowInfo.forEach((bi) => {
          if (bi.borrowedDrugId !== drugId || digits(bi.borrowedFromHn) !== hn) return;
          if (bi.returnBookingId === b.id) return;
          // Only the booking that was waiting for this medicine when it was borrowed
          const day = isoDay(bi.borrowedAt);
          if (day && (day < (b.bookingDate || '') || day > (b.dateOfUse || '9999'))) return;
          tags.push({
            kind: 'lent',
            text: th
              ? `📤 ยาถูกยืมโดย HN ${other.hn} x${bi.quantity}${bi.returned ? ` → จองคืนแล้ว ${bi.returnBookingId || ''}` : ' (ยังไม่จองคืน)'}`
              : `📤 Lent x${bi.quantity} to HN ${other.hn}${bi.returned ? ` → returned ${bi.returnBookingId || ''}` : ' (not returned yet)'}`
          });
        });
      });
    }
  }

  return tags;
}

export const BORROW_TAG_CLASS: Record<BorrowTagKind, string> = {
  borrowed: 'bg-sky-50 text-sky-800 border-sky-200',
  return: 'bg-amber-50 text-amber-800 border-amber-300',
  lent: 'bg-rose-50 text-rose-800 border-rose-200'
};
