// One-time move of all data from the old Firestore database into Supabase.
// Open /migrate, sign in with the Admin username + password used on the old system.
//
// What it does (safe to run again; it overwrites Supabase copies with the Firestore ones):
//  1. Checks the Admin's username/password against the old users list.
//  2. Creates a Supabase sign-in account for every staff member, with their current password
//     (Supabase keeps only a hash), and copies their profile without the password.
//  3. Copies drugs, owing medicines, logs and bookings. Prescription images stored inside
//     bookings (base64) are uploaded to Supabase Storage and replaced by a short reference.
// Firestore is only read, never changed. Reads used: about one per record (~2,000).

import React, { useState } from 'react';
import { supabase, usernameToEmail, authPassword, ensureAuthAccount } from '../lib/supabase';
import { uploadBase64ToStorage, isBase64Image } from '../utils/prescriptionStorage';

type Rec = Record<string, any> & { id: string };

/** Firestore values (Timestamp etc.) -> plain JSON. */
const toPlain = (value: any): any => {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value !== 'object') return value;
  if (typeof value.toDate === 'function') {
    try { return value.toDate().toISOString(); } catch { return null; }
  }
  if (Array.isArray(value)) return value.map(toPlain);
  const out: Record<string, any> = {};
  Object.keys(value).forEach((k) => {
    if (value[k] !== undefined) out[k] = toPlain(value[k]);
  });
  return out;
};

const isAdminRec = (u: Rec) => u.role === 'Admin' || (Array.isArray(u.roles) && u.roles.includes('Admin'));

export default function MigrateFromFirestore() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const log = (msg: string) => setLines((prev) => [...prev, msg]);

  const upsertRows = async (table: string, rows: Array<{ id: string; data: any; auth_uid?: string }>, chunk = 100) => {
    for (let i = 0; i < rows.length; i += chunk) {
      const part = rows.slice(i, i + chunk);
      const { error } = await supabase.from(table).upsert(part, { onConflict: 'id' });
      if (error) throw new Error(`${table} ${i + 1}-${i + part.length}: ${error.message}`);
    }
  };

  const run = async () => {
    setRunning(true);
    setFinished(false);
    setLines([]);
    try {
      log('กำลังเชื่อมต่อ Firestore (ระบบเดิม)...');
      const { db } = await import('../lib/firebase');
      const fs = await import('firebase/firestore');
      const readAll = async (name: string): Promise<Rec[]> => {
        try {
          const snap = await fs.getDocsFromServer(fs.collection(db, name));
          return snap.docs.map((d) => {
            const data = toPlain(d.data()) || {};
            delete data.updatedAt;
            return { ...data, id: d.id, __dataId: data.id ?? d.id } as Rec;
          });
        } catch (e: any) {
          if (e?.code === 'unavailable' || e?.code === 'resource-exhausted') {
            throw new Error('อ่าน Firestore ไม่ได้ (โควตาการอ่านวันนี้อาจเต็ม) กรุณาลองใหม่หลัง 15:00 น.');
          }
          throw e;
        }
      };
      const dataOf = (r: Rec): Record<string, any> => {
        const { __dataId, ...rest } = r;
        return { ...rest, id: __dataId };
      };

      // 1. Check the Admin against the old users list.
      const users = await readAll('users');
      log(`พบผู้ใช้ ${users.length} คน`);
      const key = username.trim().toLowerCase();
      const admin = users.find((u) => String(u.username || '').trim().toLowerCase() === key && u.password === password);
      if (!admin) throw new Error('ชื่อผู้ใช้หรือรหัสผ่านไม่ตรงกับระบบเดิม');
      if (!isAdminRec(admin)) throw new Error('บัญชีนี้ไม่ใช่ Admin');

      // 2. Admin sign-in account on Supabase (this browser stays signed in as the Admin).
      const email = usernameToEmail(admin.username);
      const pw = authPassword(password);
      let signedIn = await supabase.auth.signInWithPassword({ email, password: pw });
      if (signedIn.error) {
        const signUp = await supabase.auth.signUp({ email, password: pw });
        if (signUp.error) throw new Error(`สร้างบัญชี Admin ไม่สำเร็จ: ${signUp.error.message}`);
        signedIn = await supabase.auth.signInWithPassword({ email, password: pw });
      }
      if (signedIn.error || !signedIn.data.user) {
        const msg = signedIn.error?.message || '';
        throw new Error(
          /confirm/i.test(msg)
            ? 'Supabase ยังเปิด "Confirm email" อยู่ ให้ปิดที่ Authentication > Sign In / Providers > Email ก่อน แล้วกดใหม่'
            : `เข้าสู่ระบบ Supabase ไม่สำเร็จ: ${msg}`
        );
      }
      const adminUid = signedIn.data.user.id;
      const { data: ownRow } = await supabase.from('app_users').select('id').eq('auth_uid', adminUid).maybeSingle();
      if (!ownRow) {
        const { error } = await supabase.rpc('rx_bootstrap_admin', { p_id: admin.id, p_data: dataOf(admin) });
        if (error) throw new Error(`ตั้งค่า Admin คนแรกไม่สำเร็จ: ${error.message}`);
      }
      log(`✓ Admin ${admin.username} เข้าสู่ระบบ Supabase แล้ว`);

      // 3. Every staff member: sign-in account + profile.
      let userOk = 0;
      const userProblems: string[] = [];
      for (const u of users) {
        const uname = String(u.username || '').trim();
        if (!uname) continue;
        let uid: string | null = u.id === admin.id ? adminUid : null;
        if (!uid) {
          if (!u.password) {
            userProblems.push(`${uname}: ไม่มีรหัสผ่านในระบบเดิม`);
            continue;
          }
          const res = await ensureAuthAccount(uname, String(u.password));
          uid = res.uid;
          if (!uid) {
            userProblems.push(`${uname}: ${res.error || 'สร้างบัญชีไม่สำเร็จ'}`);
            continue;
          }
        }
        const data = dataOf(u);
        delete data.password;
        const { error } = await supabase.from('app_users').upsert({ id: u.id, data, auth_uid: uid }, { onConflict: 'id' });
        if (error) userProblems.push(`${uname}: ${error.message}`);
        else userOk++;
      }
      log(`✓ ผู้ใช้ ${userOk}/${users.length} คน`);
      userProblems.forEach((p) => log(`  ⚠️ ${p}`));

      // 4. Drugs, owing medicines, logs.
      const drugs = (await readAll('drugs')).filter((d) => d.id !== 'catalog-meta' && !d.isCatalogMeta);
      await upsertRows('drugs', drugs.map((d) => ({ id: d.id, data: dataOf(d) })));
      log(`✓ ยา ${drugs.length} รายการ`);

      const owing = await readAll('owing_meds');
      await upsertRows('owing_meds', owing.map((o) => ({ id: o.id, data: dataOf(o) })));
      log(`✓ ยาค้างจ่าย ${owing.length} รายการ`);

      const logs = await readAll('logs');
      await upsertRows('logs', logs.map((l) => ({ id: l.id, data: dataOf(l) })), 200);
      log(`✓ log ${logs.length} รายการ`);

      // 5. Bookings, moving inline images to Storage.
      const bookings = await readAll('bookings');
      log(`พบใบจอง ${bookings.length} ใบ กำลังย้ายรูปใบสั่งยา...`);
      let moved = 0;
      let keptInline = 0;
      for (let i = 0; i < bookings.length; i++) {
        const b = bookings[i];
        if (isBase64Image(b.prescriptionImage)) {
          const safeId = String(b.id).replace(/[^a-zA-Z0-9_-]/g, '_');
          const res = await uploadBase64ToStorage(b.prescriptionImage, b.id, 30000, `migrated/${safeId}.jpg`);
          if (res.success && res.url) {
            b.prescriptionImage = res.url;
            moved++;
          } else {
            keptInline++;
          }
        }
        if ((i + 1) % 50 === 0) log(`  ...${i + 1}/${bookings.length}`);
      }
      await upsertRows('bookings', bookings.map((b) => ({ id: b.id, data: dataOf(b) })), 50);
      log(`✓ ใบจอง ${bookings.length} ใบ (ย้ายรูป ${moved} รูป${keptInline ? `, เก็บรูปไว้ในใบจองเดิม ${keptInline} รูปเพราะอัปโหลดไม่สำเร็จ` : ''})`);

      log('เสร็จเรียบร้อย ข้อมูลใน Firestore ไม่ถูกแก้ไข');
      setFinished(true);
    } catch (e: any) {
      log(`✗ ${e?.message || String(e)}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4 font-sans">
      <div className="w-full max-w-xl bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
        <h1 className="text-lg font-extrabold text-slate-800">ย้ายข้อมูลจาก Firebase ไป Supabase</h1>
        <p className="text-xs text-slate-600 leading-relaxed">
          ใช้ชื่อผู้ใช้และรหัสผ่าน Admin ของระบบเดิม ระบบจะสร้างบัญชีเข้าสู่ระบบให้พนักงานทุกคน (ใช้รหัสผ่านเดิม)
          แล้วคัดลอกยา ใบจอง ยาค้างจ่าย และ log มาไว้ที่ Supabase พร้อมย้ายรูปใบสั่งยา
          ข้อมูลใน Firebase จะไม่ถูกแก้ไข กดซ้ำได้ (ข้อมูลใน Supabase จะถูกเขียนทับด้วยข้อมูลจาก Firebase)
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input
            className="border border-slate-200 rounded-lg p-2 text-sm"
            placeholder="ชื่อผู้ใช้ Admin"
            value={username}
            autoComplete="username"
            onChange={(e) => setUsername(e.target.value)}
            disabled={running}
          />
          <input
            className="border border-slate-200 rounded-lg p-2 text-sm"
            placeholder="รหัสผ่าน"
            type="password"
            value={password}
            autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
            disabled={running}
          />
        </div>
        <button
          type="button"
          onClick={run}
          disabled={running || !username.trim() || !password}
          className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold"
        >
          {running ? 'กำลังย้ายข้อมูล...' : 'เริ่มย้ายข้อมูล'}
        </button>
        {lines.length > 0 && (
          <pre className="bg-slate-900 text-slate-100 text-[11px] rounded-xl p-3 max-h-80 overflow-auto whitespace-pre-wrap">
            {lines.join('\n')}
          </pre>
        )}
        {finished && (
          <a href="/" className="block text-center text-sm font-bold text-emerald-700 underline">
            ไปหน้าเข้าสู่ระบบ
          </a>
        )}
      </div>
    </div>
  );
}
