import React, { useState, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import {
  BookOpen,
  FileText,
  CheckCircle2,
  UserCheck,
  PackageCheck,
  ShieldCheck,
  Layers,
  HelpCircle,
  Lightbulb,
  Ban
} from 'lucide-react';

import { ROLE_GUIDES, FAQ, OVERVIEW_STEPS, STATUS_MEANINGS, GETTING_STARTED, SUPPORT_CONTACT, type GuideRoleKey } from '../lib/roleGuideContent';

type GuideRoleTab = 'overview' | GuideRoleKey | 'faq';

const ROLE_ICONS: Record<GuideRoleKey, React.ReactNode> = {
  nurse: <UserCheck className="w-8 h-8 opacity-80 shrink-0 hidden sm:block" />,
  pharmacist: <CheckCircle2 className="w-8 h-8 opacity-80 shrink-0 hidden sm:block" />,
  stock: <PackageCheck className="w-8 h-8 opacity-80 shrink-0 hidden sm:block" />,
  admin: <ShieldCheck className="w-8 h-8 opacity-80 shrink-0 hidden sm:block" />
};

export default function RoleInstructionTab() {
  const { currentUser, language } = useApp();

  const mapUserRoleToTab = (): GuideRoleTab => {
    switch (currentUser?.role) {
      case 'Nurse':
      case 'Doctor':
        return 'nurse';
      case 'Pharmacist':
      case 'Pharmacist Assistant':
        return 'pharmacist';
      case 'Pharmacy Stock Clerk':
        return 'stock';
      case 'Admin':
        return 'admin';
      default:
        return 'overview';
    }
  };

  const [selectedRole, setSelectedRole] = useState<GuideRoleTab>(mapUserRoleToTab);

  useEffect(() => {
    setSelectedRole(mapUserRoleToTab());
  }, [currentUser?.role]);

  const roleTabs: Array<{ id: GuideRoleTab; label: string }> = [
    { id: 'overview', label: 'ภาพรวม' },
    { id: 'nurse', label: 'พยาบาล / แพทย์' },
    { id: 'pharmacist', label: 'เภสัชกร' },
    { id: 'stock', label: 'คลังยา' },
    { id: 'admin', label: 'Admin' },
    { id: 'faq', label: 'ปัญหาที่พบบ่อย' }
  ];

  const guide = selectedRole !== 'overview' && selectedRole !== 'faq' ? ROLE_GUIDES[selectedRole] : null;

  return (
    <div className="max-w-5xl mx-auto space-y-5 font-sans">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="p-3 bg-blue-50 text-blue-600 rounded-xl shrink-0">
            <BookOpen className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-800 tracking-tight">คู่มือใช้งานตามตำแหน่ง</h2>
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
              {language === 'TH'
                ? `เปิดหน้าของตำแหน่งคุณให้อัตโนมัติ (${currentUser?.role || 'Staff'}) ทำตามทีละข้อได้เลย`
                : `Opens the guide for your role (${currentUser?.role || 'Staff'}). Follow the numbered steps.`}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          <a
            href="/RxNexus_Role_Instructions.pdf"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-colors"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>PDF ฉบับย่อ</span>
          </a>
          <a
            href="/RxNexus_User_Guide.pdf"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-colors"
          >
            <Layers className="w-3.5 h-3.5" />
            <span>PDF ฉบับเต็ม</span>
          </a>
        </div>
      </div>

      {/* Tabs */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-2 flex flex-wrap gap-1.5">
        {roleTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSelectedRole(tab.id)}
            className={`flex-1 min-w-[110px] px-3 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              selectedRole === tab.id ? 'bg-blue-600 text-white shadow-sm' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* OVERVIEW */}
      {selectedRole === 'overview' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-5">
          <div className="bg-gradient-to-r from-slate-900 to-blue-900 text-white rounded-xl p-4 sm:p-5">
            <h3 className="text-base sm:text-lg font-extrabold">ใบจองยา 1 ใบ เดินทางอย่างไร</h3>
            <p className="text-xs sm:text-sm text-blue-100 mt-1">
              ทุกคนเห็นสถานะเดียวกันบน Dashboard ทันที และระบบบันทึกชื่อผู้ทำกับเวลาให้ทุกขั้น
            </p>
          </div>

          <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {OVERVIEW_STEPS.map((s) => (
              <li key={s.n} className={`border ${s.cls} rounded-xl p-4 space-y-1.5 list-none`}>
                <div className={`w-7 h-7 rounded-full ${s.dot} text-white font-bold text-xs flex items-center justify-center`}>{s.n}</div>
                <h4 className="font-bold text-sm text-slate-800">{s.what}</h4>
                <p className="text-[11px] font-semibold text-slate-500">{s.who}</p>
                <p className="text-xs text-slate-600">{s.detail}</p>
              </li>
            ))}
          </ol>

          <div>
            <h4 className="font-bold text-sm text-slate-800 mb-2">เริ่มใช้งานครั้งแรก</h4>
            <ol className="text-xs text-slate-700 space-y-1.5 list-decimal pl-5">
              {GETTING_STARTED.map((g, i) => (
                <li key={i}>{g}</li>
              ))}
            </ol>
          </div>

          <div>
            <h4 className="font-bold text-sm text-slate-800 mb-2">ความหมายของสถานะที่เห็นบ่อย</h4>
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left text-xs border-collapse">
                <tbody className="divide-y divide-slate-100 text-slate-700">
                  {STATUS_MEANINGS.map(([k, v]) => (
                    <tr key={k}>
                      <td className="p-3 font-bold whitespace-nowrap">{k}</td>
                      <td className="p-3">{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ROLE PAGES */}
      {guide && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-5">
          <div className={`bg-gradient-to-r ${guide.gradient} text-white rounded-xl p-4 sm:p-5 flex items-center justify-between gap-4`}>
            <div>
              <h3 className="text-base sm:text-lg font-extrabold">{guide.title}</h3>
              <p className="text-xs sm:text-sm opacity-90 mt-0.5">{guide.subtitle}</p>
            </div>
            {ROLE_ICONS[selectedRole as GuideRoleKey]}
          </div>

          <div>
            <h4 className="font-bold text-sm text-slate-800 mb-2">เมนูที่ใช้</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {guide.menus.map((m) => (
                <div key={m.name} className="border border-slate-200 rounded-lg px-3 py-2 text-xs">
                  <span className="font-bold text-slate-900">{m.name}</span>
                  <span className="text-slate-600"> — {m.use}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            <h4 className="font-bold text-sm text-slate-800">ทำอย่างไร</h4>
            {guide.tasks.map((task, ti) => (
              <details key={task.title} open={ti === 0} className="border border-slate-200 rounded-xl bg-slate-50/60 group">
                <summary className="cursor-pointer select-none px-4 py-3 font-bold text-sm text-slate-800 flex items-center gap-2">
                  <span className="w-6 h-6 rounded-md bg-slate-800 text-white text-xs flex items-center justify-center shrink-0">{ti + 1}</span>
                  <span>{task.title}</span>
                </summary>
                <div className="px-4 pb-4 space-y-2">
                  {task.when && <p className="text-xs text-slate-500">ใช้เมื่อ: {task.when}</p>}
                  <ol className="text-xs text-slate-700 space-y-1.5 list-decimal pl-5">
                    {task.steps.map((s, si) => (
                      <li key={si}>{s}</li>
                    ))}
                  </ol>
                  {task.tip && (
                    <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg p-2.5 text-xs text-amber-900">
                      <Lightbulb className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>{task.tip}</span>
                    </div>
                  )}
                </div>
              </details>
            ))}
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <h4 className="font-bold text-sm text-slate-800 mb-2 flex items-center gap-2">
              <Ban className="w-4 h-4 text-rose-500" />
              สิ่งที่ตำแหน่งนี้ทำไม่ได้
            </h4>
            <ul className="text-xs text-slate-700 space-y-1 list-disc pl-5">
              {guide.cannot.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* FAQ */}
      {selectedRole === 'faq' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-3">
          <h3 className="font-bold text-base text-slate-800 flex items-center gap-2">
            <HelpCircle className="w-5 h-5 text-blue-600" />
            ปัญหาที่พบบ่อย
          </h3>
          {FAQ.map((f) => (
            <details key={f.q} className="border border-slate-200 rounded-xl bg-slate-50/60">
              <summary className="cursor-pointer select-none px-4 py-3 font-bold text-sm text-slate-800">{f.q}</summary>
              <p className="px-4 pb-4 text-xs text-slate-700">{f.a}</p>
            </details>
          ))}
        </div>
      )}

      {/* Contact */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3 flex items-center gap-3 max-w-md">
        <img src={SUPPORT_CONTACT.lineQr} alt="LINE QR" className="w-20 h-20 shrink-0 rounded" />
        <div className="text-xs text-slate-700 space-y-0.5">
          <p className="font-bold text-slate-800">{SUPPORT_CONTACT.title}</p>
          <p>{SUPPORT_CONTACT.name}</p>
          <p>
            โทร{' '}
            <a href={`tel:${SUPPORT_CONTACT.phone.replace(/-/g, '')}`} className="font-semibold text-blue-700 hover:underline">
              {SUPPORT_CONTACT.phone}
            </a>
          </p>
          <p className="text-slate-500">หรือสแกน QR เพื่อเพิ่มเพื่อนทาง LINE</p>
        </div>
      </div>
    </div>
  );
}
