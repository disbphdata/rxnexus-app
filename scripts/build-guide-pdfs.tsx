/**
 * Builds the two guide PDFs in public/ from the same text as the in-app
 * "คู่มือใช้งานตาม Role" page (src/lib/roleGuideContent.tsx):
 *   public/RxNexus_Role_Instructions.pdf  (ฉบับย่อ: 1 page per role)
 *   public/RxNexus_User_Guide.pdf         (ฉบับเต็ม: every step and tip)
 *
 * Run: npm run guide:pdf
 * Needs Playwright with Chromium (npx playwright install chromium) and
 * internet access for the Sarabun web font.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRequire } from 'node:module';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import {
  ROLE_GUIDES,
  FAQ,
  OVERVIEW_STEPS,
  STATUS_MEANINGS,
  GETTING_STARTED,
  SUPPORT_CONTACT,
  type GuideRoleKey,
  type RoleGuide
} from '../src/lib/roleGuideContent';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROLE_ORDER: GuideRoleKey[] = ['nurse', 'pharmacist', 'stock', 'admin'];
const ROLE_COLORS: Record<GuideRoleKey, [string, string]> = {
  nurse: ['#1d4ed8', '#0284c7'],
  pharmacist: ['#047857', '#0d9488'],
  stock: ['#d97706', '#ea580c'],
  admin: ['#4338ca', '#1e293b']
};
const STEP_COLORS = ['#2563eb', '#059669', '#d97706', '#4f46e5'];

const QR_DATA_URL = 'data:image/png;base64,' +
  readFileSync(path.resolve(process.cwd(), 'public', SUPPORT_CONTACT.lineQr.replace(/^\//, ''))).toString('base64');

const Contact = () => (
  <div className="contact">
    <img src={QR_DATA_URL} alt="LINE QR" />
    <div>
      <p><strong>{SUPPORT_CONTACT.title}</strong></p>
      <p>{SUPPORT_CONTACT.name} · โทร {SUPPORT_CONTACT.phone}</p>
      <p style={{ color: '#64748b' }}>หรือสแกน QR เพื่อเพิ่มเพื่อนทาง LINE</p>
    </div>
  </div>
);

const thaiDate = () => {
  const d = new Date();
  return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Bangkok' });
};

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Sarabun:wght@400;600;700;800&display=swap');
@page { size: A4; margin: 12mm 12mm 14mm 12mm; }
* { box-sizing: border-box; }
body { font-family: 'Sarabun', sans-serif; color: #1e293b; margin: 0; font-size: 10pt; line-height: 1.4; }
strong { color: #0f172a; font-weight: 700; }
h1 { font-size: 22pt; margin: 0; font-weight: 800; }
h2 { font-size: 15pt; margin: 0; font-weight: 800; }
h3 { font-size: 12pt; margin: 0 0 4px; font-weight: 700; }
.page { page-break-after: always; }
.page:last-child { page-break-after: auto; }
.band { color: #fff; border-radius: 10px; padding: 12px 16px; margin-bottom: 12px; }
.band p { margin: 2px 0 0; opacity: .92; font-size: 10pt; }
.steps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
.step { border: 1px solid #e2e8f0; border-radius: 10px; padding: 8px 10px; }
.dot { width: 22px; height: 22px; border-radius: 50%; color: #fff; font-weight: 700; font-size: 9pt; display: flex; align-items: center; justify-content: center; margin-bottom: 4px; }
.step .what { font-weight: 700; }
.step .who { font-size: 8.5pt; color: #64748b; font-weight: 600; }
.step .detail { font-size: 9pt; }
table { border-collapse: collapse; width: 100%; margin-bottom: 12px; }
td, th { border: 1px solid #e2e8f0; padding: 5px 8px; text-align: left; vertical-align: top; font-size: 9.5pt; }
th { background: #f1f5f9; font-weight: 700; }
td.k { font-weight: 700; white-space: nowrap; }
ol, ul { margin: 0; padding-left: 18px; }
li { margin: 2px 0; }
.section { margin-bottom: 12px; }
.menus { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 8px; margin-bottom: 10px; }
.menu { border: 1px solid #e2e8f0; border-radius: 6px; padding: 3px 8px; font-size: 9pt; }
.task { border: 1px solid #e2e8f0; border-radius: 8px; padding: 6px 10px; margin-bottom: 6px; background: #f8fafc; break-inside: avoid; }
.task h3 { display: flex; gap: 6px; align-items: center; }
.num { background: #1e293b; color: #fff; border-radius: 5px; font-size: 9pt; min-width: 20px; height: 20px; display: inline-flex; align-items: center; justify-content: center; }
.when { font-size: 9pt; color: #64748b; margin: 0 0 3px; }
.tip { background: #fffbeb; border: 1px solid #fde68a; border-radius: 6px; padding: 5px 8px; margin-top: 5px; font-size: 9.5pt; color: #78350f; }
.cannot { background: #fff1f2; border: 1px solid #fecdd3; border-radius: 8px; padding: 8px 10px; break-inside: avoid; }
.contact { display: flex; align-items: center; gap: 10px; border: 1px solid #e2e8f0; border-radius: 8px; padding: 6px 10px; margin-top: 10px; width: fit-content; break-inside: avoid; font-size: 9pt; }
.contact img { width: 64px; height: 64px; }
.contact p { margin: 0; }
.foot { font-size: 8.5pt; color: #94a3b8; margin-top: 8px; }
/* short version: compact two-column tasks */
.short { font-size: 8.8pt; line-height: 1.35; }
.short .band { padding: 8px 14px; margin-bottom: 8px; }
.short .menus { margin-bottom: 6px; }
.short .task h3 { font-size: 10pt; }
.short .tasks { column-count: 2; column-gap: 10px; }
.short .task { padding: 6px 8px; margin-bottom: 6px; }
.short li { margin: 1px 0; }
.cover { height: 260mm; display: flex; flex-direction: column; justify-content: center; }
.cover .band { padding: 28px 24px; }
.cover .roles { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 14px; }
.cover .role { border-radius: 10px; padding: 10px 12px; color: #fff; }
`;

const Band = ({ colors, title, subtitle }: { colors: [string, string]; title: string; subtitle?: string }) => (
  <div className="band" style={{ background: `linear-gradient(90deg, ${colors[0]}, ${colors[1]})` }}>
    <h2>{title}</h2>
    {subtitle && <p>{subtitle}</p>}
  </div>
);

const Overview = ({ withRoles }: { withRoles: boolean }) => (
  <>
    <Band colors={['#0f172a', '#1e3a8a']} title="ใบจองยา 1 ใบ เดินทางอย่างไร" subtitle="ทุกคนเห็นสถานะเดียวกันบน Dashboard ทันที และระบบบันทึกชื่อผู้ทำกับเวลาให้ทุกขั้น" />
    <div className="steps">
      {OVERVIEW_STEPS.map((s, i) => (
        <div className="step" key={s.n}>
          <div className="dot" style={{ background: STEP_COLORS[i] }}>{s.n}</div>
          <div className="what">{s.what}</div>
          <div className="who">{s.who}</div>
          <div className="detail">{s.detail}</div>
        </div>
      ))}
    </div>
    <div className="section">
      <h3>เริ่มใช้งานครั้งแรก</h3>
      <ol>{GETTING_STARTED.map((g, i) => <li key={i}>{g}</li>)}</ol>
    </div>
    <div className="section">
      <h3>ความหมายของสถานะที่เห็นบ่อย</h3>
      <table>
        <tbody>
          {STATUS_MEANINGS.map(([k, v]) => (
            <tr key={k}><td className="k">{k}</td><td>{v}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
    {withRoles && (
      <div className="section">
        <h3>แต่ละตำแหน่งทำอะไร (ดูรายละเอียดหน้าถัดไป)</h3>
        <table>
          <thead><tr><th>ตำแหน่ง</th><th>งานหลัก</th></tr></thead>
          <tbody>
            {ROLE_ORDER.map((k) => (
              <tr key={k}>
                <td className="k">{ROLE_GUIDES[k].title}</td>
                <td>{ROLE_GUIDES[k].tasks.map((t) => t.title).join(' · ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </>
);

const Cannot = ({ g }: { g: RoleGuide }) => (
  <div className="cannot">
    <h3>🚫 สิ่งที่ตำแหน่งนี้ทำไม่ได้</h3>
    <ul>{g.cannot.map((c) => <li key={c}>{c}</li>)}</ul>
  </div>
);

const RolePage = ({ k, g, short }: { k: GuideRoleKey; g: RoleGuide; short: boolean; key?: React.Key }) => (
  <div className="page">
    <Band colors={ROLE_COLORS[k]} title={g.title} subtitle={g.subtitle} />
    <h3>เมนูที่ใช้</h3>
    <div className="menus">
      {g.menus.map((m) => (
        <div className="menu" key={m.name}><strong>{m.name}</strong> — {m.use}</div>
      ))}
    </div>
    {!short && <Cannot g={g} />}
    <h3 style={{ marginTop: short ? 0 : 10 }}>ทำอย่างไร</h3>
    <div className="tasks">
      {g.tasks.map((t, i) => (
        <div className="task" key={t.title}>
          <h3><span className="num">{i + 1}</span>{t.title}</h3>
          {!short && t.when && <p className="when">ใช้เมื่อ: {t.when}</p>}
          <ol>{t.steps.map((s, si) => <li key={si}>{s}</li>)}</ol>
          {!short && t.tip && <div className="tip">💡 {t.tip}</div>}
        </div>
      ))}
    </div>
    {short && <Cannot g={g} />}
  </div>
);

const FaqPage = () => (
  <div className="page">
    <Band colors={['#334155', '#475569']} title="ปัญหาที่พบบ่อย" />
    {FAQ.map((f) => (
      <div className="task" key={f.q}>
        <h3>❓ {f.q}</h3>
        <div>{f.a}</div>
      </div>
    ))}
    <Contact />
  </div>
);

const ShortDoc = () => (
  <div className="short">
    <div className="page">
      <h1>RxNexus — คู่มือแยกตามตำแหน่ง (ฉบับย่อ)</h1>
      <p className="foot" style={{ marginTop: 0, marginBottom: 10 }}>ระบบจองยาเวชภัณฑ์สำรอง &amp; เคมีบำบัด · Bangkok Hospital Pattaya · ปรับปรุง {thaiDate()}</p>
      <Overview withRoles />
      <Contact />
    </div>
    {ROLE_ORDER.map((k) => <RolePage key={k} k={k} g={ROLE_GUIDES[k]} short />)}
  </div>
);

const FullDoc = () => (
  <>
    <div className="page cover">
      <div className="band" style={{ background: 'linear-gradient(135deg, #0f172a, #1e3a8a)' }}>
        <p style={{ letterSpacing: 2, fontSize: '9pt' }}>BANGKOK HOSPITAL PATTAYA</p>
        <h1 style={{ marginTop: 6 }}>คู่มือการใช้งานระบบ RxNexus (ฉบับเต็ม)</h1>
        <p>ระบบจองยาเวชภัณฑ์สำรองและเคมีบำบัด สำหรับพยาบาล แพทย์ เภสัชกร คลังยา และผู้ดูแลระบบ</p>
        <p>ทำตามทีละข้อได้เลย ไม่ต้องมีคนสอน · ปรับปรุง {thaiDate()}</p>
      </div>
      <div className="roles">
        {ROLE_ORDER.map((k) => (
          <div className="role" key={k} style={{ background: `linear-gradient(90deg, ${ROLE_COLORS[k][0]}, ${ROLE_COLORS[k][1]})` }}>
            <strong style={{ color: '#fff' }}>{ROLE_GUIDES[k].title}</strong>
            <div style={{ fontSize: '9pt', opacity: 0.92 }}>{ROLE_GUIDES[k].subtitle}</div>
          </div>
        ))}
      </div>
      <p className="foot" style={{ marginTop: 14 }}>
        สารบัญ: ภาพรวม · พยาบาล / แพทย์ · เภสัชกร · คลังยา · Admin · ปัญหาที่พบบ่อย
      </p>
      <Contact />
    </div>
    <div className="page"><Overview withRoles={false} /></div>
    {ROLE_ORDER.map((k) => <RolePage key={k} k={k} g={ROLE_GUIDES[k]} short={false} />)}
    <FaqPage />
  </>
);

const html = (body: React.ReactElement, title: string) =>
  `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><title>${title}</title><style>${CSS}</style></head><body>${renderToStaticMarkup(body)}</body></html>`;

const footer = (label: string) =>
  `<div style="width:100%;font-size:8px;color:#94a3b8;padding:0 12mm;display:flex;justify-content:space-between;font-family:Sarabun,Loma,sans-serif">` +
  `<span>${label}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;

async function main() {
  const outDir = path.resolve(process.cwd(), 'public');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const jobs: Array<[React.ReactElement, string, string]> = [
    [<ShortDoc />, 'RxNexus_Role_Instructions.pdf', 'RxNexus คู่มือแยกตามตำแหน่ง (ฉบับย่อ)'],
    [<FullDoc />, 'RxNexus_User_Guide.pdf', 'RxNexus คู่มือการใช้งาน (ฉบับเต็ม)']
  ];
  for (const [doc, file, label] of jobs) {
    await page.setContent(html(doc, label), { waitUntil: 'networkidle' });
    await page.evaluate(() => (document as any).fonts.ready);
    await page.pdf({
      path: path.join(outDir, file),
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate: footer(label),
      margin: { top: '12mm', bottom: '14mm', left: '12mm', right: '12mm' }
    });
    console.log('wrote', file);
  }
  await browser.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
