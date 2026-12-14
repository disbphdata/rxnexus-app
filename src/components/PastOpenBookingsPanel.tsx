import React, { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { Booking, formatDateToDMY, toLocalIsoDate } from '../types';
import { doc, setDoc, updateDoc } from '../lib/db';
import { History, CheckCircle2 } from 'lucide-react';

/**
 * Admin tool: bookings whose date of use has passed but were never marked
 * "verified" by a pharmacist or "arrived" by the stock room. These keep showing as open
 * work on the dashboard. Ticked ones are closed with a note that they were closed afterwards.
 */
export default function PastOpenBookingsPanel() {
  const { bookings, language, currentUser, spawnAlert, loadAllBookings, allBookingsLoaded } = useApp();
  const th = language === 'TH';
  const today = toLocalIsoDate();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');

  const openPast = useMemo(
    () =>
      bookings
        .filter(
          (b) =>
            !(b as any).deleted &&
            !b.cancelStatus?.approved &&
            b.dateOfUse &&
            b.dateOfUse < today &&
            ((b.pharmacistVerification?.status || 'Pending') === 'Pending' ||
              (b.clerkVerification?.status || 'Pending') !== 'Ready-to-use')
        )
        .sort((a, b) => a.dateOfUse.localeCompare(b.dateOfUse)),
    [bookings, today]
  );

  if (currentUser?.role !== 'Admin') return null;

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allSelected = openPast.length > 0 && openPast.every((b) => selected.has(b.id));

  const closeSelected = async () => {
    const targets = openPast.filter((b) => selected.has(b.id));
    if (targets.length === 0) return;
    setBusy(true);
    const actor = currentUser?.name || 'Admin';
    const nowIso = new Date().toISOString();
    const note = th ? 'ปิดงานย้อนหลัง (ไม่ได้กดในระบบตอนใช้งานจริง)' : 'Closed afterwards (not marked in the system at the time)';
    let done = 0;
    const failed: string[] = [];
    for (const b of targets) {
      setProgress(`${done + 1}/${targets.length}`);
      try {
        const patch: Partial<Booking> & Record<string, any> = {
          closedRetroactively: { by: actor, at: nowIso }
        };
        if ((b.pharmacistVerification?.status || 'Pending') === 'Pending') {
          patch.pharmacistVerification = {
            ...(b.pharmacistVerification || {}),
            status: 'Verified',
            verifiedBy: `${actor} (${th ? 'ปิดย้อนหลัง' : 'closed afterwards'})`,
            verifiedAt: nowIso
          } as any;
        }
        if ((b.clerkVerification?.status || 'Pending') !== 'Ready-to-use') {
          const cv: any = { ...(b.clerkVerification || {}) };
          if (!cv.orderedBy) {
            cv.orderedBy = actor;
            cv.orderedAt = nowIso;
          }
          cv.status = 'Ready-to-use';
          cv.verifiedBy = actor;
          cv.verifiedAt = nowIso;
          cv.arrivalNote = note;
          patch.clerkVerification = cv;
        }
        await updateDoc(doc('bookings', b.id), patch);
        done++;
      } catch (e) {
        console.error('[PastOpen] close failed', b.id, e);
        failed.push(b.id);
      }
    }
    try {
      const logId = 'log-' + Date.now();
      await setDoc(doc('logs', logId), {
        id: logId,
        timestamp: nowIso,
        userId: currentUser?.id || 'admin',
        userName: actor,
        userRole: currentUser?.role || 'Admin',
        action: 'Close Past Bookings',
        details: `Closed ${done} past bookings afterwards: ${targets.filter((t) => !failed.includes(t.id)).map((t) => t.id).join(', ')}`
      });
    } catch (e) {
      console.warn('[PastOpen] log failed', e);
    }
    setBusy(false);
    setProgress('');
    setSelected(new Set());
    spawnAlert(
      failed.length
        ? (th ? `ปิดงานย้อนหลัง ${done} ใบ, ไม่สำเร็จ ${failed.length} ใบ: ${failed.join(', ')}` : `Closed ${done}, failed ${failed.length}: ${failed.join(', ')}`)
        : (th ? `ปิดงานย้อนหลังเรียบร้อย ${done} ใบ` : `Closed ${done} past bookings`),
      failed.length ? 'warning' : 'success'
    );
  };

  const stepLabel = (b: Booking) => {
    const ph = (b.pharmacistVerification?.status || 'Pending') === 'Pending';
    const cs = b.clerkVerification?.status || 'Pending';
    const parts: string[] = [];
    if (ph) parts.push(th ? 'เภสัชยังไม่ตรวจ' : 'not verified');
    if (cs === 'Pending') parts.push(th ? 'คลังยังไม่สั่ง' : 'not ordered');
    else if (cs === 'Accepted') parts.push(th ? 'ยังไม่กดของมาถึง' : 'arrival not confirmed');
    return parts.join(', ');
  };

  return (
    <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-amber-50 text-amber-600 rounded-xl shrink-0">
            <History className="w-6 h-6" />
          </div>
          <div>
            <h3 className="font-bold text-slate-800 text-base">
              {th ? `ใบจองที่เลยวันใช้ยาแล้วแต่ยังค้างสถานะ (${openPast.length})` : `Past bookings still open (${openPast.length})`}
            </h3>
            <p className="text-xs text-slate-500">
              {th
                ? 'ติ๊กใบที่ใช้ยาไปแล้วจริง แล้วกดปิดงาน ระบบจะใส่สถานะครบและบันทึกว่าเป็นการปิดย้อนหลังโดยใคร'
                : 'Tick bookings that were actually used, then close them. Each is marked as closed afterwards, with your name.'}
            </p>
          </div>
        </div>
        <div className="flex gap-2 shrink-0">
          {!allBookingsLoaded && (
            <button
              type="button"
              onClick={() => loadAllBookings()}
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-xs font-bold cursor-pointer"
            >
              {th ? 'โหลดใบเก่ากว่า 90 วันด้วย' : 'Include older than 90 days'}
            </button>
          )}
          <button
            type="button"
            disabled={busy || selected.size === 0}
            onClick={closeSelected}
            className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            {busy ? (th ? `กำลังปิด ${progress}` : `Closing ${progress}`) : th ? `ปิดงานที่ติ๊ก (${selected.size})` : `Close ticked (${selected.size})`}
          </button>
        </div>
      </div>

      {openPast.length > 0 && (
        <div className="border border-slate-200 rounded-xl overflow-auto max-h-96">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600 sticky top-0">
              <tr>
                <th className="p-2 w-8">
                  <input
                    type="checkbox"
                    aria-label={th ? 'เลือกทั้งหมด' : 'Select all'}
                    checked={allSelected}
                    onChange={(e) => setSelected(e.target.checked ? new Set(openPast.map((b) => b.id)) : new Set())}
                    className="w-4 h-4 cursor-pointer accent-emerald-600"
                  />
                </th>
                <th className="p-2">{th ? 'เลขที่ใบจอง' : 'Booking'}</th>
                <th className="p-2">{th ? 'ผู้ป่วย' : 'Patient'}</th>
                <th className="p-2">{th ? 'วันใช้ยา' : 'Date of use'}</th>
                <th className="p-2">{th ? 'ยา' : 'Medicine'}</th>
                <th className="p-2">{th ? 'ค้างที่' : 'Open step'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {openPast.map((b) => (
                <tr key={b.id} onClick={() => toggle(b.id)} className={`cursor-pointer ${selected.has(b.id) ? 'bg-emerald-50' : 'hover:bg-slate-50'}`}>
                  <td className="p-2" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={b.id}
                      checked={selected.has(b.id)}
                      onChange={() => toggle(b.id)}
                      className="w-4 h-4 cursor-pointer accent-emerald-600"
                    />
                  </td>
                  <td className="p-2 font-mono whitespace-nowrap">{b.id}</td>
                  <td className="p-2">
                    <span className="font-bold block">{b.patientName}</span>
                    <span className="text-[10px] text-slate-500">HN: {b.hn}</span>
                  </td>
                  <td className="p-2 whitespace-nowrap">{formatDateToDMY(b.dateOfUse)}</td>
                  <td className="p-2">{(b.medications || []).map((m) => `${m.drugName} x${m.quantity}`).join(', ')}</td>
                  <td className="p-2 text-amber-700 font-semibold">{stepLabel(b)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
