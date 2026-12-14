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

type GuideRoleTab = 'overview' | 'nurse' | 'pharmacist' | 'stock' | 'admin' | 'faq';

/** One task in the guide: a title, numbered steps, and an optional tip. */
interface GuideTask {
  title: string;
  when?: string;
  steps: React.ReactNode[];
  tip?: React.ReactNode;
}

interface RoleGuide {
  title: string;
  subtitle: string;
  gradient: string;
  icon: React.ReactNode;
  menus: Array<{ name: string; use: string }>;
  tasks: GuideTask[];
  cannot: string[];
}

const B = ({ children }: { children: React.ReactNode }) => <strong className="text-slate-900">{children}</strong>;

const ROLE_GUIDES: Record<Exclude<GuideRoleTab, 'overview' | 'faq'>, RoleGuide> = {
  nurse: {
    title: 'พยาบาล / แพทย์ (Nurse / Doctor)',
    subtitle: 'จองยาให้ผู้ป่วย ติดตามสถานะ แก้ใบที่ถูกส่งกลับ และแจ้ง Hold / เปลี่ยนวัน',
    gradient: 'from-blue-700 to-sky-600',
    icon: <UserCheck className="w-8 h-8 opacity-80 shrink-0 hidden sm:block" />,
    menus: [
      { name: 'ลงทะเบียนจองยา', use: 'สร้างใบจองใหม่ (พยาบาลจะเข้าหน้านี้ทันทีหลัง Login)' },
      { name: 'Dashboard', use: 'ดูว่าใบจองอยู่ขั้นไหน, แก้ไข, ขอยกเลิก, Hold / เปลี่ยนวัน' },
      { name: 'ปฏิทินคิวผู้ป่วย', use: 'ดูว่าวันไหนมีผู้ป่วยใช้ยาอะไรบ้าง' },
      { name: 'ประเมินราคายา Onco', use: 'คำนวณราคายาเคมีบำบัดให้ผู้ป่วยก่อนจอง' },
      { name: 'รายการยาค้างส่ง', use: 'ดูยาที่ยังส่งไม่ครบ' }
    ],
    tasks: [
      {
        title: 'จองยาใบใหม่',
        steps: [
          <>เปิดเมนู <B>ลงทะเบียนจองยา</B></>,
          <>เลือกประเภท <B>ยาทั่วไป</B> หรือ <B>Oncology</B></>,
          <>กรอก <B>HN</B> (10 หลัก ระบบใส่ขีดให้เอง เช่น 02-25-012345), <B>ชื่อผู้ป่วย</B>, <B>แผนก</B> และ <B>วันที่ใช้ยา</B></>,
          <>ช่องชื่อยา: พิมพ์ชื่อยาบางส่วน แล้วคลิกเลือกจากรายการที่ขึ้นมา ใส่ <B>จำนวน</B> แล้วกดเพิ่ม ทำซ้ำถ้ามีหลายตัว</>,
          <>เลือก <B>สิทธิราคา</B> (OPD / IPD / พนักงาน / IT) ระบบคิดเงินให้เอง</>,
          <>แนบรูปใบสั่งยา (ถ้ามี) และใส่หมายเหตุ เช่น Regimen / Cycle</>,
          <>กด <B>บันทึกข้อมูล</B> รอจนปุ่มกลับมาปกติ จะได้เลขใบจอง เช่น RXN-20261214-001</>
        ],
        tip: <>ถ้าผู้ป่วยรายนี้มีใบจองวันเดียวกันที่มียาตัวเดียวกันอยู่แล้ว ระบบจะขึ้น <B>กรอบสีเหลือง</B> บอกเลขใบเดิม ถ้าเผลอจองซ้ำให้กด <B>ไม่บันทึก</B> ถ้าตั้งใจจองเพิ่มจริงให้กด <B>ยืนยันจองเพิ่มอีกใบ</B></>
      },
      {
        title: 'ดูว่าใบจองไปถึงไหนแล้ว',
        steps: [
          <>เปิด <B>Dashboard</B> หรือพิมพ์ HN / ชื่อผู้ป่วยในช่องค้นหาด้านบน</>,
          <>ดูช่อง <B>สถานะการตรวจสอบ</B>: บรรทัดแรกคือเภสัชกร (รอตรวจ / ยอมรับแล้ว / ไม่ผ่าน) บรรทัดที่สองคือคลัง (รอสั่ง / สั่งซื้อแล้ว / ของมาถึงแล้ว)</>,
          <>กดปุ่ม <B>PDF</B> ท้ายแถวเพื่อพิมพ์ใบราคาให้ผู้ป่วย</>
        ]
      },
      {
        title: 'เมื่อเภสัชกรส่งใบจองกลับ (Verify ไม่ผ่าน)',
        when: 'ใบจองขึ้นป้ายสีแดง "Verify ไม่ผ่าน" และมีเสียงเตือน',
        steps: [
          <>กดแท็บ <B>Verify ไม่ผ่าน</B> บน Dashboard</>,
          <>กด <B>ดูเหตุผล</B> (ข้างสถานะ Verify ไม่ผ่าน) อ่านว่าเภสัชกรให้แก้อะไร</>,
          <>กด <B>แก้ไขเพื่อจองใหม่</B> ข้อมูลเดิมยังอยู่ครบ แก้เฉพาะจุดที่ผิด</>,
          <>กดบันทึก ใบจองจะกลับไปให้เภสัชกรตรวจอีกครั้ง (Re-verify)</>
        ]
      },
      {
        title: 'แก้ไขใบจอง (เช่น เปลี่ยนจำนวน)',
        steps: [
          <>หาใบจองใน Dashboard แล้วกด <B>ไอคอนดินสอ</B></>,
          <>แก้ข้อมูลแล้วกดบันทึก</>
        ],
        tip: <>ถ้าแก้ HN, วันที่ หรือยา แล้วไปตรงกับใบอื่นที่มีอยู่ ระบบจะเตือนเหมือนตอนจองใหม่</>
      },
      {
        title: 'Hold หรือ เปลี่ยนวันใช้ยา',
        when: 'ผู้ป่วยเลื่อนนัด หรือแพทย์สั่งพักยา',
        steps: [
          <>กดปุ่ม <B>Hold</B> หรือ <B>เปลี่ยนวัน</B> ที่แถวของใบจอง</>,
          <>ใส่เหตุผลและชื่อผู้แจ้ง แล้วยืนยัน ป้ายจะขึ้นให้ทุกคนเห็น คลังจะได้ชะลอการเตรียมยา</>,
          <>เมื่อจะใช้ยาต่อ กด <B>Continue</B> เพื่อปลด Hold</>
        ]
      },
      {
        title: 'ขอยกเลิกใบจอง',
        steps: [
          <>กดปุ่ม <B>ขอยกเลิก</B> ที่แถวของใบจอง</>,
          <>เลือกเหตุผล ใส่ชื่อผู้ขอ แล้วยืนยัน</>,
          <>รอเภสัชกรหรือ Admin กดอนุมัติ ใบที่อนุมัติยกเลิกแล้วจะไม่ขึ้นใน Report และปฏิทินอีก</>
        ]
      },
      {
        title: 'ยืมยาของผู้ป่วยอีกคนมาใช้ก่อน',
        when: 'ผู้ป่วย B ต้องใช้ยาด่วน จึงใช้ยาที่จองไว้ให้ผู้ป่วย A ไปก่อน',
        steps: [
          <>เปิดใบจองของผู้ป่วย B (ใบใหม่หรือแก้ไขใบเดิม) แล้วกด <B>+ บันทึกการยืมยา</B></>,
          <>เลือกยา จำนวน และ <B>HN ของผู้ป่วย A</B> ที่ยืมมา แล้วกด <B>เพิ่มบันทึกการยืมยานี้</B> และบันทึกใบจอง</>,
          <>ระบบจะเตือนให้จองยาคืนให้ A กดปุ่ม <B>จองยาคืน HN …</B> ใน Dashboard ฟอร์มจะกรอกข้อมูลให้เอง ตรวจแล้วกดบันทึก</>
        ],
        tip: <>ป้ายที่บรรทัดยา: <B>🤝</B> = ใบนี้ยืมยาคนอื่นมาแล้ว, <B>🔄 จองคืน</B> = ใบนี้เบิกทดแทนยาที่ถูกยืม (ไม่ใช่ใบซ้ำ), <B>📤</B> = ยาของใบนี้ถูกคนอื่นยืมไป</>
      }
    ],
    cannot: [
      'ตรวจ Verify ใบสั่งยา (เภสัชกรเท่านั้น)',
      'กดยืนยันสั่งซื้อ / ของมาถึง (คลังยาเท่านั้น)',
      'ลบใบจอง (Admin เท่านั้น ถ้าไม่ใช้แล้วให้กด "ขอยกเลิก")',
      'เพิ่มหรือแก้ไขข้อมูลยาในคลังข้อมูลยา'
    ]
  },

  pharmacist: {
    title: 'เภสัชกร / ผู้ช่วยเภสัชกร (Pharmacist / Assistant)',
    subtitle: 'ตรวจใบสั่งยา (Verify Rx) ก่อนส่งให้คลัง พิมพ์ Report และดูแลรายการยา',
    gradient: 'from-emerald-700 to-teal-600',
    icon: <CheckCircle2 className="w-8 h-8 opacity-80 shrink-0 hidden sm:block" />,
    menus: [
      { name: 'Dashboard', use: 'ใบที่รอตรวจ (แท็บ "รอ Verify"), คำขอยกเลิก, Hold' },
      { name: 'Report รายการยา', use: 'พิมพ์รายการยาตามช่วงวัน / ห้องยา และเลือกพิมพ์เฉพาะบรรทัด' },
      { name: 'คลังข้อมูลยาและราคา', use: 'เพิ่มยาใหม่ และขอแก้ / ขอลบยา (Admin อนุมัติ)' },
      { name: 'รายการยาค้างส่ง', use: 'ติดตามยาที่ยังส่งไม่ครบ' }
    ],
    tasks: [
      {
        title: 'ตรวจใบสั่งยา (Verify Rx)',
        steps: [
          <>เปิด <B>Dashboard</B> แล้วกดแท็บ <B>รอ Verify</B> (ตัวเลขบนแท็บคือจำนวนที่รอ)</>,
          <>กดปุ่ม <B>Verify Rx</B> ที่ใบจอง (ถ้าผู้จองแก้แล้วส่งกลับมา ปุ่มจะเป็น <B>Re-verify Rx</B>)</>,
          <>ดูรูปใบสั่งยา ใช้ลูกกลิ้งเมาส์ซูมดูขนาดยาได้ แล้วเทียบกับรายการยาและจำนวนในใบจอง</>,
          <>เลือก <B>ห้องยาที่จ่ายจริง</B> (Phar IV / A1 / E3 / E6 / D / JTHPhar) และตรวจชื่อผู้ตรวจ</>,
          <>ถูกต้อง: กด <B>ทบทวนสำเร็จ (Verify Complete)</B> สถานะจะเป็น "ยอมรับแล้ว" และคลังจะเห็นใบนี้ต่อ</>,
          <>ไม่ถูกต้อง: กด <B>Verify ไม่ผ่าน (Not Approved)</B> เลือกเหตุผล และ <B>ต้องเขียน Note</B> บอกสิ่งที่ต้องแก้ แล้วกด <B>ยืนยัน Verify ไม่ผ่าน</B> ใบจะกลับไปหาผู้จอง</>
        ]
      },
      {
        title: 'อนุมัติ / ปฏิเสธ คำขอยกเลิก',
        steps: [
          <>กดแท็บ <B>คำขอยกเลิก</B> บน Dashboard</>,
          <>อ่านเหตุผลและชื่อผู้ขอ แล้วกด <B>อนุมัติยกเลิก</B> หรือ <B>ปฏิเสธ</B></>
        ]
      },
      {
        title: 'พิมพ์ Report รายการยา',
        steps: [
          <>เปิด <B>Report รายการยา</B> เลือกกรองตาม <B>วันใช้ยา</B> หรือ <B>วันจอง</B>, ช่วงวันที่, ประเภทยา และห้องยา</>,
          <>ถ้าต้องการพิมพ์ทั้งหมด กด <B>พิมพ์</B> ได้เลย</>,
          <>ถ้าต้องการพิมพ์บางบรรทัด: ติ๊กช่องหน้าบรรทัดยาที่ต้องการ หรือกด <B>💉 ติ๊กเฉพาะยาเคมีบำบัด</B> (ไม่รวมยา premed และยาเม็ด / แคปซูล) ตรวจแล้วค่อยกดพิมพ์</>,
          <>กด <B>ล้างที่ติ๊ก</B> เพื่อกลับไปพิมพ์ทั้งหมด</>
        ],
        tip: <>ใบที่อนุมัติยกเลิกแล้วจะไม่ขึ้นใน Report</>
      },
      {
        title: 'จองยาในนามเภสัชกร',
        steps: [
          <>เปิด <B>ลงทะเบียนจองยา</B> กรอกข้อมูลเหมือนพยาบาล</>,
          <>ต้องเลือก <B>ห้องยาที่ใช้ยา (Pharmacy Location)</B> ทุกครั้ง ถ้าไม่เลือกจะบันทึกไม่ได้</>
        ]
      },
      {
        title: 'เพิ่มยาใหม่ / ขอแก้ / ขอลบยา',
        steps: [
          <>เปิด <B>คลังข้อมูลยาและราคา</B></>,
          <>เพิ่มยา: กด <B>ลงทะเบียนรายการเวชภัณฑ์ใหม่เข้าระบบ</B> กรอกชื่อ, Stock Code, ประเภท และราคาแต่ละสิทธิ (ยาโครงการใส่ราคา 0 ได้)</>,
          <>แก้ / ลบ: กดปุ่มที่แถวของยา ใส่เหตุผล ระบบจะส่งคำขอให้ Admin อนุมัติก่อน</>
        ],
        tip: <>ถ้าเห็นป้าย <B>⚠️ รหัสซ้ำกับยาอื่น</B> แปลว่ามียามากกว่า 1 ตัวใช้ Stock Code เดียวกัน ควรตรวจว่าถูกต้อง</>
      }
    ],
    cannot: [
      'ผู้ช่วยเภสัชกร: ตรวจ Verify Rx และแก้ไขใบจองไม่ได้ (ดู Dashboard, Report และยาค้างส่งได้)',
      'กดยืนยันสั่งซื้อ / ของมาถึง (คลังยาเท่านั้น)',
      'ลบใบจอง และลบยาจากคลังข้อมูลยาโดยตรง (Admin เท่านั้น)'
    ]
  },

  stock: {
    title: 'เจ้าหน้าที่คลังยา (Pharmacy Stock Clerk)',
    subtitle: 'สั่งซื้อยาหลังเภสัชกรตรวจแล้ว ยืนยันของมาถึง และบันทึกการยืมยา',
    gradient: 'from-amber-600 to-orange-600',
    icon: <PackageCheck className="w-8 h-8 opacity-80 shrink-0 hidden sm:block" />,
    menus: [
      { name: 'Dashboard', use: 'ใบที่ต้องสั่งซื้อ / รอของมาถึง และแก้ใบจองเพื่อบันทึกยืมยา' },
      { name: 'Report รายการยา', use: 'พิมพ์ใบจัดเตรียมยา A4 สรุปยอดตามห้องยา' },
      { name: 'คลังข้อมูลยาและราคา › ทวนสอบ Order', use: 'ตรวจสต็อกซ้ำเมื่อมีปัญหา' },
      { name: 'รายการยาค้างส่ง', use: 'ติ๊กส่งยาที่ค้างเมื่อส่งครบ' }
    ],
    tasks: [
      {
        title: 'ขั้นที่ 1: ยืนยันการสั่งซื้อ (1/2)',
        when: 'เภสัชกร Verify ผ่านแล้ว และคุณสั่งซื้อยาไปแล้ว',
        steps: [
          <>ใน <B>Dashboard</B> หาใบที่ช่องคลังเป็น <B>รอยืนยันสั่งซื้อ</B></>,
          <>กดปุ่ม <B>ยืนยันการสั่งซื้อ (1/2)</B> หน้าต่างจะแสดงผู้ป่วย, HN, ห้องยา, ยา + Stock Code และหมายเหตุ</>,
          <>ตรวจรายการยาให้ตรง ดู <B>ป้ายที่บรรทัดยา</B> ด้วย (ดูหัวข้อยืมยาด้านล่าง)</>,
          <>ใส่เลข PO / หมายเหตุ (ถ้ามี) แล้วกด <B>ยืนยันการสั่งซื้อจริง</B> ระบบบันทึกชื่อและเวลาให้</>
        ]
      },
      {
        title: 'ขั้นที่ 2: ยืนยันของมาถึง (2/2)',
        when: 'ยามาส่งถึงคลังแล้ว',
        steps: [
          <>กดปุ่มสีเขียว <B>ยืนยันของมาถึง (2/2)</B> ที่ใบจอง</>,
          <>ตรวจข้อมูลขั้นที่ 1 ที่แสดงอยู่ ใส่เลข Lot / หมายเหตุ (ถ้ามี)</>,
          <>กด <B>ยืนยันของมาถึงจริง</B> สถานะจะเป็น "ของมาถึงแล้ว"</>
        ],
        tip: <>ชี้เมาส์ที่ช่อง <B>Stock:</B> เพื่อดู PO, Lot และเวลาเต็มได้ตลอด</>
      },
      {
        title: 'บันทึกการยืมยา',
        when: 'ผู้ป่วย B ใช้ยาของผู้ป่วย A ไปก่อน',
        steps: [
          <>หาใบจองของผู้ป่วย B ใน Dashboard (หรือค้นหา HN) แล้วกด <B>ไอคอนดินสอ</B></>,
          <>กด <B>+ บันทึกการยืมยา</B> เลือกยา จำนวน และ HN ของผู้ป่วย A แล้วกด <B>เพิ่มบันทึกการยืมยานี้</B></>,
          <>กดบันทึกใบจอง ระบบจะเตือนให้ <B>จองยาคืน HN</B> ของผู้ป่วย A</>,
          <>เมื่อจองคืน ใบใหม่ของ A จะมีป้าย <B>🔄 จองคืน</B></>
        ],
        tip: <>ป้ายที่บรรทัดยา: <B>🤝 ยืมยาจาก HN …</B> = ใบนี้ใช้ยาที่ยืมมาแล้ว อาจไม่ต้องเบิกเพิ่ม · <B>🔄 จองคืน</B> = เบิกทดแทนยาที่ถูกยืม ไม่ใช่ใบซ้ำ · <B>📤 ยาถูกยืมโดย HN …</B> = ยาของใบนี้ถูกยืมไปแล้ว</>
      },
      {
        title: 'พิมพ์ใบจัดเตรียมยา (Report รายการยา)',
        steps: [
          <>เปิด <B>Report รายการยา</B> เลือกช่วงวันที่และห้องยา</>,
          <>กดพิมพ์ เอกสาร A4 มีตารางสรุปยอดยาตามห้อง และตารางแยกรายผู้ป่วย</>
        ]
      },
      {
        title: 'ยาค้างส่ง และ Hold',
        steps: [
          <>เปิด <B>รายการยาค้างส่ง</B> กรองตามห้องยา แล้วติ๊กเมื่อส่งยาครบ</>,
          <>ใบที่ขึ้นป้าย <B>Hold</B> หรือ <B>เปลี่ยนวัน</B> ให้ชะลอการเตรียมยาไว้ก่อน</>
        ]
      }
    ],
    cannot: [
      'ตรวจ Verify ใบสั่งยา (เภสัชกรเท่านั้น)',
      'กด Hold / เปลี่ยนวัน (พยาบาล / แพทย์)',
      'ลบใบจอง (Admin เท่านั้น)',
      'เพิ่มหรือแก้ไขข้อมูลยา'
    ]
  },

  admin: {
    title: 'ผู้ดูแลระบบ (Admin)',
    subtitle: 'ดูแลผู้ใช้ อนุมัติการแก้ข้อมูลยา ลบใบจอง สำรองข้อมูล และนำเข้า Excel',
    gradient: 'from-indigo-700 to-slate-800',
    icon: <ShieldCheck className="w-8 h-8 opacity-80 shrink-0 hidden sm:block" />,
    menus: [
      { name: 'จัดการข้อมูลเจ้าหน้าที่', use: 'อนุมัติผู้สมัคร, กำหนด Role, ตั้งรหัสผ่านใหม่' },
      { name: 'บันทึกประวัติระบบ', use: 'ดูว่าใครทำอะไร เมื่อไร' },
      { name: 'จัดการฐานข้อมูล', use: 'นำเข้า Excel, ปิดใบค้างย้อนหลัง, สำรองข้อมูล, ล้างรูปเก่า' },
      { name: 'คลังข้อมูลยาและราคา', use: 'อนุมัติคำขอแก้ / ลบยาจากเภสัชกร' }
    ],
    tasks: [
      {
        title: 'อนุมัติผู้ใช้ใหม่',
        when: 'มีแถบแจ้งเตือนผู้สมัครใหม่ด้านบน',
        steps: [
          <>เปิด <B>จัดการข้อมูลเจ้าหน้าที่</B></>,
          <>ตรวจชื่อและ Role ที่ขอ แก้ Role ให้ถูกถ้าจำเป็น แล้วกด <B>อนุมัติ</B></>
        ],
        tip: <>หน้าสมัครเลือก Admin ไม่ได้ ถ้าต้องการให้ใครเป็น Admin ให้แก้ Role ในหน้านี้</>
      },
      {
        title: 'อนุมัติการแก้ / ลบยา',
        steps: [
          <>เมื่อมีแถบแจ้งเตือนคำขอแก้ยา เปิด <B>คลังข้อมูลยาและราคา</B></>,
          <>อ่านเหตุผลแล้วกด <B>อนุมัติ</B> หรือ <B>ปฏิเสธ</B></>
        ]
      },
      {
        title: 'ลบใบจอง',
        steps: [
          <>กดไอคอนถังขยะที่ใบจอง แล้วยืนยัน</>,
          <>ใบจองจะถูกซ่อนจากทุกหน้า แต่ข้อมูลยังเก็บไว้ในฐานข้อมูล และบันทึกชื่อผู้ลบ</>
        ],
        tip: <>ถ้าผู้ป่วยไม่ใช้ยาแล้ว ควรใช้ "ขอยกเลิก" แทนการลบ เพื่อให้มีประวัติเหตุผล</>
      },
      {
        title: 'นำเข้าข้อมูลจาก Excel',
        steps: [
          <>เปิด <B>จัดการฐานข้อมูล</B> แล้วเลือกไฟล์ Excel ในส่วนนำเข้า</>,
          <>ตรวจตาราง: แถวที่มี <B>⚠️ วันใช้ยาอาจสลับวัน/เดือน</B> ให้เทียบกับต้นฉบับก่อน</>,
          <>แถวที่ซ้ำกับข้อมูลในระบบจะถูกส่งไปหน้าตรวจซ้ำ ไม่เขียนทับของเดิม</>,
          <>กดนำเข้าเมื่อตรวจครบ</>
        ],
        tip: <>ห้ามกดปุ่ม <B>ลบข้อมูล Excel ที่ Merge ก่อนหน้า</B> เว้นแต่ต้องการลบใบที่นำเข้าจาก Excel ทั้งหมดจริง ๆ</>
      },
      {
        title: 'ปิดใบจองที่ค้างย้อนหลัง',
        when: 'วันใช้ยาผ่านไปแล้ว แต่ยังไม่มีใครกดตรวจหรือกดของมาถึง',
        steps: [
          <>เปิด <B>จัดการฐานข้อมูล</B> ดูส่วน <B>ใบจองที่เลยวันใช้ยาแล้วแต่ยังค้างสถานะ</B></>,
          <>ช่อง "ค้างที่" บอกว่าค้างขั้นไหน ติ๊กเฉพาะใบที่ใช้ยาไปแล้วจริง</>,
          <>กด <B>ปิดงานที่ติ๊ก</B> ระบบจะบันทึกว่าปิดย้อนหลังโดยใคร เมื่อไร</>
        ]
      },
      {
        title: 'สำรองข้อมูล และดูแลพื้นที่',
        steps: [
          <>ทุกเดือน กด <B>ส่งออกข้อมูลทั้งหมด (JSON)</B> ในหน้าจัดการฐานข้อมูล แล้วเก็บไฟล์ไว้ (ระบบฟรีไม่มีสำรองอัตโนมัติ)</>,
          <>ถ้าพื้นที่รูปใกล้เต็ม ใช้ <B>ล้างรูปเก่า</B> ข้อมูลใบจองยังอยู่ครบ</>
        ],
        tip: <>ถ้าไม่มีใครเปิดระบบเกิน 7 วัน ฐานข้อมูลฟรีจะหยุดพักชั่วคราว ให้เข้า Supabase เพื่อเปิดใหม่</>
      }
    ],
    cannot: ['Admin ทำได้ทุกอย่าง แต่ควรให้แต่ละขั้นทำโดยคนที่รับผิดชอบ เพื่อให้ประวัติในระบบถูกต้อง']
  }
};

const FAQ: Array<{ q: string; a: React.ReactNode }> = [
  { q: 'กดบันทึกแล้วไม่มีอะไรเกิดขึ้น', a: <>ดูกรอบสีแดงเหนือปุ่มบันทึก จะบอกว่าช่องไหนยังไม่กรอก เช่น HN ไม่ครบ 10 หลัก หรือยังไม่ได้เพิ่มยา</> },
  { q: 'ขึ้นกรอบสีเหลือง "มีใบจองที่มียาตัวเดียวกันอยู่แล้ว"', a: <>ผู้ป่วยรายนี้มีใบจองวันเดียวกันที่มียาตัวเดียวกันแล้ว ถ้าเผลอจองซ้ำกด <B>ไม่บันทึก</B> แล้วไปแก้ใบเดิมแทน ถ้าตั้งใจจองเพิ่มกด <B>ยืนยันจองเพิ่มอีกใบ</B></> },
  { q: 'หาใบจองไม่เจอ', a: <>พิมพ์ HN หรือชื่อในช่องค้นหาด้านบน (ไม่ต้องใส่ขีด จุด หรือเว้นวรรคก็ได้) ใบที่เก่ากว่า 90 วันอาจต้องเลือกช่วงวันที่ในปฏิทินหรือ Report ก่อน</> },
  { q: 'ไม่เห็นปุ่มที่คู่มือบอก', a: <>แต่ละ Role เห็นปุ่มไม่เหมือนกัน ดูหัวข้อ "สิ่งที่ Role นี้ทำไม่ได้" ถ้าต้องการสิทธิ์เพิ่มให้แจ้ง Admin</> },
  { q: 'ยอดเงินเป็น 0', a: <>ยาโครงการตั้งราคาไว้ 0 ตามจริง ถ้าไม่ใช่ยาโครงการให้แจ้งเภสัชกรตรวจราคาในคลังข้อมูลยา</> },
  { q: 'ลืมรหัสผ่าน', a: <>แจ้ง Admin ให้ตั้งรหัสผ่านใหม่ในเมนูจัดการข้อมูลเจ้าหน้าที่</> }
];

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
            {[
              { n: 1, who: 'พยาบาล / แพทย์ / เภสัชกร', what: 'จองยา', detail: 'กรอก HN, ชื่อ, วันใช้ยา, ยา แล้วบันทึก', cls: 'border-blue-200 bg-blue-50/40', dot: 'bg-blue-600' },
              { n: 2, who: 'เภสัชกร', what: 'ตรวจใบสั่งยา', detail: 'Verify ผ่าน หรือส่งกลับให้แก้พร้อมเหตุผล', cls: 'border-emerald-200 bg-emerald-50/40', dot: 'bg-emerald-600' },
              { n: 3, who: 'คลังยา', what: 'สั่งซื้อ (1/2) → ของมาถึง (2/2)', detail: 'กด 2 ครั้ง ระบบลงเวลาให้', cls: 'border-amber-200 bg-amber-50/40', dot: 'bg-amber-600' },
              { n: 4, who: 'ห้องยา / วอร์ด', what: 'ใช้ยากับผู้ป่วย', detail: 'Hold / เปลี่ยนวัน / ยืมยา ได้ระหว่างทาง', cls: 'border-indigo-200 bg-indigo-50/40', dot: 'bg-indigo-600' }
            ].map((s) => (
              <li key={s.n} className={`border ${s.cls} rounded-xl p-4 space-y-1.5 list-none`}>
                <div className={`w-7 h-7 rounded-full ${s.dot} text-white font-bold text-xs flex items-center justify-center`}>{s.n}</div>
                <h4 className="font-bold text-sm text-slate-800">{s.what}</h4>
                <p className="text-[11px] font-semibold text-slate-500">{s.who}</p>
                <p className="text-xs text-slate-600">{s.detail}</p>
              </li>
            ))}
          </ol>

          <div>
            <h4 className="font-bold text-sm text-slate-800 mb-2">ความหมายของสถานะที่เห็นบ่อย</h4>
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left text-xs border-collapse">
                <tbody className="divide-y divide-slate-100 text-slate-700">
                  {[
                    ['รอ Verify', 'รอเภสัชกรตรวจใบสั่งยา'],
                    ['ยอมรับแล้ว', 'เภสัชกรตรวจผ่าน รอคลังสั่งซื้อ'],
                    ['Verify ไม่ผ่าน', 'เภสัชกรส่งกลับให้ผู้จองแก้ (กด "ดูเหตุผล")'],
                    ['ยืนยันสั่งซื้อแล้ว', 'คลังสั่งยาแล้ว รอของมา'],
                    ['ของมาถึงแล้ว', 'ยาอยู่ที่คลังพร้อมใช้'],
                    ['Hold / เปลี่ยนวัน', 'ชะลอการเตรียมยา'],
                    ['คำขอยกเลิก', 'รอเภสัชกรหรือ Admin อนุมัติ'],
                    ['🤝 / 🔄 / 📤', 'ยืมยามาแล้ว / ใบจองคืน / ยาถูกยืมไป']
                  ].map(([k, v]) => (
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
            {guide.icon}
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
    </div>
  );
}
