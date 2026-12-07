import React, { useState, useMemo, useEffect } from 'react';
import * as XLSX from 'xlsx';
import { useApp } from '../context/AppContext';
import {
  Booking,
  BookingMedication,
  Drug,
  DuplicateBookingCase,
  formatDateToDMY,
  normalizePatientNamePrefix
} from '../types';
import {
  FileSpreadsheet,
  Upload,
  Download,
  AlertTriangle,
  AlertCircle,
  CheckCircle2,
  Trash2,
  XCircle,
  ShieldAlert,
  CopyCheck,
  PlusCircle,
  Edit
} from 'lucide-react';

interface ParsedExcelRow {
  rowKey: string;
  rowNumber: number;
  hn: string;
  hnDigits: string;
  patientName: string;
  dateOfUse: string;
  bookingDate: string;
  department: string;
  pharmacyLocation: string;
  priceType: 'employee' | 'opd' | 'ipd' | 'it';
  doctor: string;
  nurse: string;
  pharmacist: string;
  regimen: string;
  note: string;
  rawComplete: string;
  normalizedStatus: 'On process' | 'Complete' | 'Purchase' | 'Medicine' | 'Cancle';
  rawDrugText: string;
  rawStockCode: string;
  quantity: number;
  rawDrugEntries?: Array<{ name: string; stockCode?: string; quantity: number }>;
  matchedMedications: BookingMedication[];
  mode: 'General' | 'Oncology';
  totalAmount: number;
  missingDrugs: string[];
  trustedFromFirebase?: boolean;
  excelOriginalPatientName?: string;
  inFileDuplicateOfRow?: number;
  matchedExistingBooking?: Booking;
  duplicateReason?: string;
}

function formatHNAutoDash(rawVal: unknown): { formatted: string; digits: string } {
  let digits = String(rawVal ?? '').replace(/\D/g, '');
  if (!digits) return { formatted: '', digits: '' };

  // Excel strips leading zero from numeric cells like 0213000249 -> 213000249
  if (digits.length === 9 && digits.startsWith('2')) {
    digits = '0' + digits;
  } else if (digits.length === 8) {
    digits = '02' + digits;
  }

  if (digits.length > 10) {
    digits = digits.slice(0, 10);
  }

  let formatted = '';
  if (digits.length > 0) formatted += digits.slice(0, 2);
  if (digits.length > 2) formatted += '-' + digits.slice(2, 4);
  if (digits.length > 4) formatted += '-' + digits.slice(4, 10);

  return { formatted, digits };
}

function formatDateToDDMMYYYY(dateStr: string): string {
  if (!dateStr) return '-';
  const parts = dateStr.split('-');
  if (parts.length === 3 && parts[0].length === 4) {
    const [year, month, day] = parts;
    return `${day.padStart(2, '0')}/${month.padStart(2, '0')}/${year}`;
  }
  return dateStr;
}

const THAI_MONTH_MAP: Record<string, number> = {
  'ม.ค.': 1, 'มค': 1, 'มกราคม': 1,
  'ก.พ.': 2, 'กพ': 2, 'กุมภาพันธ์': 2,
  'มี.ค.': 3, 'มีค': 3, 'มีนาคม': 3,
  'เม.ย.': 4, 'เมย': 4, 'เมษายน': 4,
  'พ.ค.': 5, 'พค': 5, 'พฤษภาคม': 5,
  'มิ.ย.': 6, 'มิย': 6, 'มิถุนายน': 6,
  'ก.ค.': 7, 'กค': 7, 'กรกฎาคม': 7,
  'ส.ค.': 8, 'สค': 8, 'สิงหาคม': 8,
  'ก.ย.': 9, 'กย': 9, 'กันยายน': 9,
  'ต.ค.': 10, 'ตค': 10, 'ตุลาคม': 10,
  'พ.ย.': 11, 'พย': 11, 'พฤศจิกายน': 11,
  'ธ.ค.': 12, 'ธค': 12, 'ธันวาคม': 12
};

function normalizeTwoOrFourDigitYear(rawYear: number): number {
  if (rawYear < 100) {
    return rawYear >= 55 ? 2500 + rawYear - 543 : 2000 + rawYear;
  }
  return rawYear > 2400 ? rawYear - 543 : rawYear;
}

function buildIsoIfValid(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2200) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseExcelDate(rawVal: unknown, fallbackIsoDate: string): string {
  if (rawVal === null || rawVal === undefined || rawVal === '') return fallbackIsoDate;

  if (rawVal instanceof Date && !isNaN(rawVal.getTime())) {
    const adjusted = new Date(rawVal.getTime() + 12 * 60 * 60 * 1000);
    const y = normalizeTwoOrFourDigitYear(adjusted.getUTCFullYear());
    return buildIsoIfValid(y, adjusted.getUTCMonth() + 1, adjusted.getUTCDate()) || fallbackIsoDate;
  }

  if (typeof rawVal === 'number' && rawVal > 20000 && rawVal < 400000) {
    const parsed = XLSX.SSF.parse_date_code(Math.floor(rawVal));
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const y = normalizeTwoOrFourDigitYear(parsed.y);
      return buildIsoIfValid(y, parsed.m, parsed.d) || fallbackIsoDate;
    }
  }

  const str = String(rawVal).trim();
  if (!str) return fallbackIsoDate;

  // Numeric serial passed as string
  if (/^\d{5,6}(\.\d+)?$/.test(str)) {
    const num = Number(str);
    if (num > 20000 && num < 400000) {
      const parsed = XLSX.SSF.parse_date_code(Math.floor(num));
      if (parsed && parsed.y && parsed.m && parsed.d) {
        const y = normalizeTwoOrFourDigitYear(parsed.y);
        return buildIsoIfValid(y, parsed.m, parsed.d) || fallbackIsoDate;
      }
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY or DD/MM/YY
  const dmyMatch = str.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})(?:\s.*)?$/);
  if (dmyMatch) {
    const d = parseInt(dmyMatch[1], 10);
    const m = parseInt(dmyMatch[2], 10);
    const y = normalizeTwoOrFourDigitYear(parseInt(dmyMatch[3], 10));
    const iso = buildIsoIfValid(y, m, d);
    if (iso) return iso;
  }

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = str.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const y = normalizeTwoOrFourDigitYear(parseInt(isoMatch[1], 10));
    const m = parseInt(isoMatch[2], 10);
    const d = parseInt(isoMatch[3], 10);
    const iso = buildIsoIfValid(y, m, d);
    if (iso) return iso;
  }

  // Thai month string e.g. "7 ธ.ค. 2569" or "07 ธ.ค. 69"
  const thaiMatch = str.match(/^(\d{1,2})\s+([^\s\d]+)\s+(\d{2,4})/);
  if (thaiMatch) {
    const d = parseInt(thaiMatch[1], 10);
    const m = THAI_MONTH_MAP[thaiMatch[2].trim()];
    const y = normalizeTwoOrFourDigitYear(parseInt(thaiMatch[3], 10));
    if (m) {
      const iso = buildIsoIfValid(y, m, d);
      if (iso) return iso;
    }
  }

  const d = new Date(str);
  if (!isNaN(d.getTime())) {
    const y = normalizeTwoOrFourDigitYear(d.getFullYear());
    return buildIsoIfValid(y, d.getMonth() + 1, d.getDate()) || fallbackIsoDate;
  }

  return fallbackIsoDate;
}

function normalizeHeader(h: string): string {
  return String(h || '')
    .toLowerCase()
    .replace(/[\s_\-./()]+/g, '');
}

const UNIT_TOKENS = new Set([
  'mg', 'mcg', 'ug', 'g', 'kg', 'ml', 'l', 'iu', 'unit', 'units', 'meq', 'mmol', 'pct', 'percent'
]);

const DRUG_FORM_NOISE_WORDS = new Set([
  'vial', 'vials', 'inj', 'injection', 'dose', 'doses', 'amp', 'ampoule', 'ampoules',
  'by', 'case', 'bycase', 'prefilled', 'prefill', 'pre', 'filled', 'pen', 'syringe', 'syringes', 'pfs', 'pfp',
  'sol', 'solution', 'conc', 'concentrate', 'inf', 'infusion', 'iv', 'sc', 'im', 'implant',
  'tab', 'tabs', 'tablet', 'tablets', 'cap', 'caps', 'capsule', 'capsules',
  'bag', 'btl', 'bottle', 'box', 'pack', 'packs', 'kit', 'syr', 'cartridge', 'set', 'ea', 'pc', 'pcs',
  'local', 'original', 's'
]);

function normalizeDrugStr(s: string): string {
  return String(s || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .toLowerCase()
    .replace(/pre[\s\-–—]*fill(?:ed)?[\s\-–—]*syringes?/g, 'pfs')
    .replace(/pre[\s\-–—]*fill(?:ed)?[\s\-–—]*pens?/g, 'pfp')
    .replace(/\(?\s*(?:box|pack|packs)\s*=?\s*\d+\s*(?:'?s|pcs?|set|ea|tabs?|caps?)?\s*\)?/gi, '')
    .replace(/[\s\-–—()[\],.:;*…<>'"’`_=@]+/g, '')
    .trim();
}

function tokenizeDrug(s: string): string[] {
  return String(s || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .toLowerCase()
    .replace(/^[\s\-•*]+|^\d+[.)]\s+/, '')
    .replace(/pre[\s\-–—]*fill(?:ed)?[\s\-–—]*syringes?/g, ' pfs ')
    .replace(/pre[\s\-–—]*fill(?:ed)?[\s\-–—]*pens?/g, ' pfp ')
    .replace(/\(?\s*(?:box|pack|packs)\s*=?\s*\d+\s*(?:'?s|pcs?|set|ea|tabs?|caps?)?\s*\)?/gi, ' ')
    .replace(/(^|\s|[/\-–—(])(\.\d+)/g, '$10$2')
    .replace(/(\d),(\d{3})/g, '$1$2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/[/\-–—()[\],:;*+…<>'"’`_=@]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);
}

const EXCEL_DRUG_SYNONYM_MAP: Array<{
  excelName: string;
  stockCode: string;
  fallbackName: string;
}> = [
  {
    excelName: 'Remsima (100 mg) [Local] (><)[BY..CASE]',
    stockCode: '51111720000005',
    fallbackName: 'REMSIMA 120 MG INJ PFS (INFLIXIMAB)[BY..CASE]'
  },
  {
    excelName: 'TREMFYA INJ (100 MG/ML) PFS…(BY CASE)',
    stockCode: '51012040103014',
    fallbackName: 'Tremfya INJ (100 mg/mL) PFS(By Case)'
  },
  {
    excelName: 'Synvisc ONE INJ (48 mg/ 6 mL) Syringe',
    stockCode: '51142148000041',
    fallbackName: 'Synvisc ONE INJ (48 mg/ 6 mL) Syringe....[By Case]'
  },
  {
    excelName: "CIBINQO 200 MG TABLET...(BY CASE) (Box 28's)",
    stockCode: '51004110108005',
    fallbackName: 'Cibinqo 200 mg TABLET(By case)'
  },
  {
    excelName: 'Xolair 150 Mg. Inj (Omalizumab) .... [By Case]',
    stockCode: '51018030424034',
    fallbackName: 'Xolair 150 mg/mL INJ PFS[By Case]'
  },
  {
    excelName: 'STEQEYMA INJ (ustekinumab) (130 mg/26 mL)',
    stockCode: '51201500150001',
    fallbackName: 'SteQeyma 90 mg prefilled syringe (BY CASE)'
  },
  {
    excelName: 'REMICADE (INFLIXIMAB) 100 MG INJ',
    stockCode: '51111720000001',
    fallbackName: 'Remicade (Infliximab) 100 Mg Inj [Original] ><'
  },
  {
    excelName: 'Tremfya 200 mg/2 mL INJ PFS',
    stockCode: '51202700150000',
    fallbackName: 'Tremfya 200 mg/2 mL INJ PFS…(By Case)'
  },
  {
    excelName: 'STEQEYMA 90 mg SC (ustekinumab)',
    stockCode: '51201500150001',
    fallbackName: 'SteQeyma 90 mg prefilled syringe (BY CASE)'
  },
  {
    excelName: 'STELARA PRE-FILLED SYRINGE INJ (90 MG / 1 ML)() [BY CASE]',
    stockCode: '51012040103010',
    fallbackName: 'Stelara PFS(90 mg / 1 mL)() [By Case]'
  },
  {
    excelName: "BRUKINSA 80 MG CAPSULE (120'S).......[BY CASE] — 80 mg capsule",
    stockCode: '51012010512003',
    fallbackName: "Brukinsa 80 mg CAPSULE (120'S)[By Case]"
  },
  {
    excelName: "BRUKINSA 80 MG CAPSULE (120'S)(FOC), InVEGA TABLET( 3 Mg) (@,**)",
    stockCode: '51202000150002',
    fallbackName: "Brukinsa 80 mg CAPSULE (120'S)(FOC)"
  },
  {
    excelName: "ENZACORD (ENZALUTAMIDE) CAPSULE 40 MG (28'S) (FOC)",
    stockCode: '51111802000012',
    fallbackName: "ENZALUTAMIDE CAPSULE 40 MG (28'S) (FOC)"
  },
  {
    excelName: 'Imatinib 400 mg (indochina)',
    stockCode: '51111722000006',
    fallbackName: "Imatinib 400 mg(Glivec-SS)[30'S] By CASE"
  },
  {
    excelName: "Kisqali Tablet _200 Mg_ (Box =21's Tab)….By Case",
    stockCode: '51111722000008',
    fallbackName: "Kisqali 200 Mg(Box =21's Tab)By Case"
  },
  {
    excelName: 'ALVONESP 40 MCG (DARBEPOETIN ALFA) PFS [BY CASE][**] — 40 mcg/0.5mL solution for injections (0.5 mL)',
    stockCode: '51131507150001',
    fallbackName: 'Alvonesp 40 mcg (Darbepoetin alfa) PFS [BY CASE][**]'
  },
  {
    excelName: 'RESYNIV 60 MG/ML INJ - PFS',
    stockCode: '51182428150001',
    fallbackName: 'Resyniv 60 mg/mL INJ - PFS (Denosumab) (Prolia-ss) (Bycase)'
  },
  {
    excelName: 'Valvir 450 mg Tab. (Valganciclovir) ... [By case]',
    stockCode: '51102333000002',
    fallbackName: 'Valvir 450 mg Tab. (Valganciclovir)[By case]'
  },
  {
    excelName: 'Evenity (105 mg/1.17mL) [Box = 2 Prefill-Syringe] --- (By Case)',
    stockCode: '51013050224009',
    fallbackName: 'Evenity (105 mg/1.17mL) [Box=2 PFS](By Case)'
  },
  {
    excelName: "Lenalidomide (25 mg) CAPSULE (21'S)",
    stockCode: '51012040124025',
    fallbackName: "Lenalidomide 25 mg (Alvogen) CAP (21'S)"
  },
  {
    excelName: 'MIDODRINE HCL 2.5',
    stockCode: '51151727000006',
    fallbackName: 'Midodrine HCl 2.5 mg TAB.(By Case)'
  },
  {
    excelName: 'Leuprostin 5 mg',
    stockCode: '51111876150000',
    fallbackName: 'Leuprostin Sandoz 5 mg PFS IMPLANT[By Case]'
  },
  {
    excelName: 'Hyrimoz (40 mg/0.8 mL) Prefill - Pen (Box = 2 Set)',
    stockCode: '51142145000009',
    fallbackName: "Hyrimoz (40 mg/0.8 mL) PFP (Box=2'S)"
  },
  {
    excelName: 'SANDOSTATIN LAR INJ (30 MG) VIAL (**,><)',
    stockCode: '51182304000004',
    fallbackName: 'Sandostatin LAR Inj (30 Mg) Vial (**,><)'
  },
  {
    excelName: 'Glucagen Autokit inj',
    stockCode: '51008040101001',
    fallbackName: 'Glucagen INJ (1 mg) [Glucagon]...(By…case)'
  }
];

function extractStrengthNumbers(tokens: string[]): string[] {
  return tokens
    .filter((t) => /^\d+(\.\d+)?$/.test(t))
    .map((t) => String(parseFloat(t)));
}

function checkStrengthMatch(qNums: string[], dNums: string[]): 'exact' | 'prefix' | 'mismatch' {
  if (qNums.length === 0 && dNums.length === 0) return 'exact';
  if (qNums.length === 0 || dNums.length === 0) return 'mismatch';
  if (qNums.join('|') === dNums.join('|')) return 'exact';
  const minLen = Math.min(qNums.length, dNums.length);
  if (minLen >= 1 && qNums[0] === dNums[0]) {
    for (let i = 0; i < minLen; i++) {
      if (qNums[i] !== dNums[i]) return 'mismatch';
    }
    return 'prefix';
  }
  return 'mismatch';
}

function getCoreDrugTokens(tokens: string[]): string[] {
  return tokens.filter((t) => !DRUG_FORM_NOISE_WORDS.has(t));
}

function findColumnValue(row: Record<string, unknown>, aliases: string[]): unknown {
  const entries = Object.entries(row);
  for (const alias of aliases) {
    const target = normalizeHeader(alias);
    const exact = entries.find(([k]) => normalizeHeader(k) === target);
    if (exact && String(exact[1] ?? '').trim() !== '') return exact[1];
  }
  for (const alias of aliases) {
    const target = normalizeHeader(alias);
    const partial = entries.find(([k]) => normalizeHeader(k).includes(target));
    if (partial && String(partial[1] ?? '').trim() !== '') return partial[1];
  }
  return '';
}

function normalizeCompleteStatus(raw: unknown): 'On process' | 'Complete' | 'Purchase' | 'Medicine' | 'Cancle' {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (!s || s.includes('on process') || s.includes('onprocess') || s === 'pending' || s.includes('กำลัง')) {
    return 'On process';
  }
  if (s.includes('cancle') || s.includes('cancel') || s.includes('ยกเลิก')) {
    return 'Cancle';
  }
  if (s.includes('purchase') || s.includes('order') || s.includes('สั่งซื้อ')) {
    return 'Purchase';
  }
  if (s === 'medicine' || s.includes('med') || s.includes('verify') || s.includes('ตรวจสอบแล้ว')) {
    return 'Medicine';
  }
  if (s.includes('complete') || s.includes('finish') || s.includes('done') || s.includes('เสร็จ')) {
    return 'Complete';
  }
  return 'On process';
}

function normalizePriceType(raw: unknown): 'employee' | 'opd' | 'ipd' | 'it' {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s.includes('emp') || s.includes('พนักงาน')) return 'employee';
  if (s.includes('ipd') || s.includes('ผู้ป่วยใน')) return 'ipd';
  if (s === 'it' || s.includes('inter')) return 'it';
  return 'opd';
}

function normalizePharmacyLocation(raw: unknown): string {
  const s = String(raw ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!s) return '';
  const compact = s.toLowerCase().replace(/[\s_\-.]+/g, '');
  if (compact === 'iv' || compact === 'phariv' || compact === 'ห้องยาiv') return 'Phar IV';
  if (compact === 'a1' || compact === 'phara1' || compact === 'ห้องยาa1') return 'Phar A1';
  if (compact === 'e3' || compact === 'phare3' || compact === 'ห้องยาe3') return 'Phar E3';
  if (compact === 'e6' || compact === 'phare6' || compact === 'ห้องยาe6') return 'Phar E6';
  if (compact === 'd' || compact === 'phard' || compact === 'ห้องยาd') return 'Phar D';
  return s;
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function isFuzzyDrugTokenMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 5 || b.length < 5) return false;
  if (a.slice(0, 2) !== b.slice(0, 2)) return false;
  const maxDist = Math.min(a.length, b.length) >= 8 ? 2 : 1;
  return levenshteinDistance(a, b) <= maxDist;
}

function matchSingleDrug(
  nameQuery: string,
  stockCodeQuery: string,
  drugs: Drug[]
): Drug | undefined {
  const activeDrugs = drugs.filter((d) => !d.deleteRequested);

  const codeClean = stockCodeQuery.trim().toLowerCase();
  if (codeClean) {
    const byCode = activeDrugs.find((d) => d.stockCode.trim().toLowerCase() === codeClean);
    if (byCode) return byCode;
  }

  const cleanedQuery = nameQuery.trim().replace(/^[\s\-•*]+|^\d+[.)]\s+/, '').trim();
  const nameTrim = cleanedQuery.toLowerCase();
  if (!nameTrim) return undefined;

  // 0. Explicit hospital Excel alias -> stockCode / target drug mapping
  const norm = normalizeDrugStr(cleanedQuery);
  const rawCompactQuery = cleanedQuery.toLowerCase().replace(/[\s…]+/g, '');
  const aliasEntry = EXCEL_DRUG_SYNONYM_MAP.find(
    (entry) =>
      normalizeDrugStr(entry.excelName) === norm ||
      entry.excelName.toLowerCase().replace(/[\s…]+/g, '') === rawCompactQuery
  );
  if (aliasEntry) {
    const byAliasStock = activeDrugs.find(
      (d) => d.stockCode.trim().toLowerCase() === aliasEntry.stockCode.toLowerCase()
    );
    if (byAliasStock) return byAliasStock;

    const fallbackNorm = normalizeDrugStr(aliasEntry.fallbackName);
    const byAliasName = activeDrugs.find((d) => normalizeDrugStr(d.name) === fallbackNorm);
    if (byAliasName) return byAliasName;
  }

  // 1. Exact lowercase name
  const exact = activeDrugs.find((d) => d.name.trim().toLowerCase() === nameTrim);
  if (exact) return exact;

  // 2. Case & punctuation-collapsed match (e.g. "SCAPHO (150 MG/ML) PRE-FILLED PEN -- BY CASE --" === "Scapho (150 mg/mL) Pre-filled Pen By Case")
  const byNorm = activeDrugs.find(
    (d) => normalizeDrugStr(d.name) === norm || normalizeDrugStr(d.stockCode) === norm
  );
  if (byNorm) return byNorm;

  // 3. Tokenize and enforce equal strength numbers + same drug name
  const qTokens = tokenizeDrug(cleanedQuery);
  const qNums = extractStrengthNumbers(qTokens);
  const qNumsKey = qNums.join('|');
  const qCore = getCoreDrugTokens(qTokens);
  const qCoreKey = qCore.join(' ');
  const qAlphaTokens = qCore.filter((t) => !/^\d+(\.\d+)?$/.test(t));
  const qNameTokens = qAlphaTokens.filter((t) => !UNIT_TOKENS.has(t) && t.length >= 2);
  const qUnitTokens = qAlphaTokens.filter((t) => UNIT_TOKENS.has(t));

  if (qCoreKey) {
    const coreExactMatches = activeDrugs.filter((d) => {
      const dTokens = tokenizeDrug(d.name);
      const dNumsKey = extractStrengthNumbers(dTokens).join('|');
      const dCoreKey = getCoreDrugTokens(dTokens).join(' ');
      return dCoreKey === qCoreKey && dNumsKey === qNumsKey;
    });
    if (coreExactMatches.length === 1) return coreExactMatches[0];
    if (coreExactMatches.length > 1) {
      const qTokenSet = new Set(qTokens);
      let best = coreExactMatches[0];
      let bestScore = -1;
      coreExactMatches.forEach((cand) => {
        const dTokens = tokenizeDrug(cand.name);
        const overlap = dTokens.filter((t) => qTokenSet.has(t)).length;
        if (overlap > bestScore) {
          bestScore = overlap;
          best = cand;
        }
      });
      return best;
    }
  }

  // 4. Same drug name + compatible strength (exact strength or primary strength prefix like "Eylea 8 mg" -> "Eylea 8 mg/0.07 ml ...")
  if (qNameTokens.length > 0 && qNameTokens[0].length >= 3) {
    const qRoot = qNameTokens[0];
    const scoredCandidates = activeDrugs
      .map((d) => {
        const dTokens = tokenizeDrug(d.name);
        const dNums = extractStrengthNumbers(dTokens);
        const strengthMatch = checkStrengthMatch(qNums, dNums);
        if (strengthMatch === 'mismatch') return null;

        const dCore = getCoreDrugTokens(dTokens);
        const dAlpha = dCore.filter((t) => !/^\d+(\.\d+)?$/.test(t));
        const dNameTokens = dAlpha.filter((t) => !UNIT_TOKENS.has(t) && t.length >= 2);
        const dUnitTokens = dAlpha.filter((t) => UNIT_TOKENS.has(t));
        if (dNameTokens.length === 0) return null;

        // Ensure primary drug name matches (either root-to-root or primary name word present)
        const dAlphaSet = new Set(dAlpha);
        const qAlphaSet = new Set(qAlphaTokens);
        const rootLinked =
          dNameTokens[0] === qRoot ||
          dAlphaSet.has(qRoot) ||
          qAlphaSet.has(dNameTokens[0]);
        if (!rootLinked) return null;

        // If both sides specify primary units, first unit must not contradict (e.g. mcg vs mg)
        if (qUnitTokens.length > 0 && dUnitTokens.length > 0 && qUnitTokens[0] !== dUnitTokens[0]) {
          return null;
        }

        const allQueryNamePresent = qNameTokens.every((t) => dAlphaSet.has(t));
        const allCandNamePresent = dNameTokens.every((t) => qAlphaSet.has(t));
        if (!allQueryNamePresent && !allCandNamePresent) return null;

        const qTokenSet = new Set(qTokens);
        const overlapScore = dTokens.filter((t) => qTokenSet.has(t)).length;
        return {
          drug: d,
          isExactStrength: strengthMatch === 'exact',
          exactAlpha: allQueryNamePresent && allCandNamePresent,
          rootExact: dNameTokens[0] === qRoot,
          overlapScore
        };
      })
      .filter(
        (
          x
        ): x is {
          drug: Drug;
          isExactStrength: boolean;
          exactAlpha: boolean;
          rootExact: boolean;
          overlapScore: number;
        } => x !== null
      )
      .sort((a, b) => {
        if (a.isExactStrength !== b.isExactStrength) return a.isExactStrength ? -1 : 1;
        if (a.rootExact !== b.rootExact) return a.rootExact ? -1 : 1;
        if (a.exactAlpha !== b.exactAlpha) return a.exactAlpha ? -1 : 1;
        return b.overlapScore - a.overlapScore;
      });

    if (scoredCandidates.length === 1) {
      return scoredCandidates[0].drug;
    }
    if (scoredCandidates.length > 1) {
      const top = scoredCandidates[0];
      const second = scoredCandidates[1];
      if (
        (top.isExactStrength && !second.isExactStrength) ||
        (top.exactAlpha && !second.exactAlpha) ||
        top.overlapScore > second.overlapScore
      ) {
        return top.drug;
      }
    }

    // 4b. Minor spelling typo tolerance (e.g. "Dipherline 3.75 mg" -> "DIPHERELINE PR INJ 3.75 MG") with STRICT strength & unit check
    const fuzzyCandidates = activeDrugs
      .map((d) => {
        const dTokens = tokenizeDrug(d.name);
        const dNums = extractStrengthNumbers(dTokens);
        const strengthMatch = checkStrengthMatch(qNums, dNums);
        if (strengthMatch === 'mismatch') return null;

        const dCore = getCoreDrugTokens(dTokens);
        const dAlpha = dCore.filter((t) => !/^\d+(\.\d+)?$/.test(t));
        const dNameTokens = dAlpha.filter((t) => !UNIT_TOKENS.has(t) && t.length >= 2);
        const dUnitTokens = dAlpha.filter((t) => UNIT_TOKENS.has(t));
        if (dNameTokens.length === 0) return null;

        if (qUnitTokens.length > 0 && dUnitTokens.length > 0 && qUnitTokens[0] !== dUnitTokens[0]) {
          return null;
        }

        const rootFuzzyMatched =
          dNameTokens.some((dt) => isFuzzyDrugTokenMatch(qRoot, dt)) ||
          qNameTokens.some((qt) => isFuzzyDrugTokenMatch(qt, dNameTokens[0]));
        if (!rootFuzzyMatched) return null;

        const allQueryFuzzyPresent = qNameTokens.every((qt) =>
          dNameTokens.some((dt) => isFuzzyDrugTokenMatch(qt, dt))
        );
        const allCandFuzzyPresent = dNameTokens.every((dt) =>
          qNameTokens.some((qt) => isFuzzyDrugTokenMatch(qt, dt))
        );
        if (!allQueryFuzzyPresent && !allCandFuzzyPresent) return null;

        const totalEditDistance = qNameTokens.reduce((sum, qt) => {
          const bestDist = Math.min(...dNameTokens.map((dt) => levenshteinDistance(qt, dt)));
          return sum + bestDist;
        }, 0);
        const qTokenSet = new Set(qTokens);
        const overlapScore = dTokens.filter((t) => qTokenSet.has(t)).length;

        return {
          drug: d,
          isExactStrength: strengthMatch === 'exact',
          totalEditDistance,
          overlapScore
        };
      })
      .filter(
        (
          x
        ): x is {
          drug: Drug;
          isExactStrength: boolean;
          totalEditDistance: number;
          overlapScore: number;
        } => x !== null
      )
      .sort((a, b) => {
        if (a.isExactStrength !== b.isExactStrength) return a.isExactStrength ? -1 : 1;
        if (a.totalEditDistance !== b.totalEditDistance) return a.totalEditDistance - b.totalEditDistance;
        return b.overlapScore - a.overlapScore;
      });

    if (fuzzyCandidates.length === 1) {
      return fuzzyCandidates[0].drug;
    }
    if (fuzzyCandidates.length > 1) {
      const top = fuzzyCandidates[0];
      const second = fuzzyCandidates[1];
      if (
        (top.isExactStrength && !second.isExactStrength) ||
        top.totalEditDistance < second.totalEditDistance ||
        top.overlapScore > second.overlapScore
      ) {
        return top.drug;
      }
    }
  }

  // 5. Fallback startsWith / unique contains ONLY when strength numbers match or prefix-match
  if (norm.length >= 4) {
    const strengthMatched = activeDrugs.filter((d) => {
      const dNums = extractStrengthNumbers(tokenizeDrug(d.name));
      return checkStrengthMatch(qNums, dNums) !== 'mismatch';
    });

    const startsWithMatches = strengthMatched.filter((d) => normalizeDrugStr(d.name).startsWith(norm));
    if (startsWithMatches.length === 1) return startsWithMatches[0];

    const containsMatches = strengthMatched.filter(
      (d) => normalizeDrugStr(d.name).includes(norm) || norm.includes(normalizeDrugStr(d.name))
    );
    if (containsMatches.length === 1) return containsMatches[0];
  }

  return undefined;
}

function resolveMedicationsFromRaw(
  rawDrugText: string,
  rawStockCode: string,
  quantity: number,
  priceType: 'employee' | 'opd' | 'ipd' | 'it',
  drugs: Drug[],
  rawDrugEntries?: Array<{ name: string; stockCode?: string; quantity: number }>
): {
  matchedMedications: BookingMedication[];
  missingDrugs: string[];
  mode: 'General' | 'Oncology';
  totalAmount: number;
} {
  const matchedMedications: BookingMedication[] = [];
  const missingDrugs: string[] = [];

  if (rawDrugEntries && rawDrugEntries.length > 0) {
    rawDrugEntries.forEach((entry) => {
      const entryName = String(entry.name || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .trim();
      const entryCode = String(entry.stockCode || '').trim();
      const entryQty = Number(entry.quantity) > 0 ? Number(entry.quantity) : 1;
      if (!entryName && !entryCode) return;

      const wholeMatch = matchSingleDrug(entryName, entryCode, drugs);
      if (wholeMatch) {
        const unitPrice = Number(wholeMatch.prices?.[priceType] ?? wholeMatch.prices?.opd ?? 0);
        matchedMedications.push({
          drugId: wholeMatch.id,
          drugName: wholeMatch.name,
          stockCode: wholeMatch.stockCode,
          quantity: entryQty,
          priceType,
          unitPrice,
          totalPrice: unitPrice * entryQty
        });
      } else {
        const subTokens = entryName
          .split(/[\n;|]+/)
          .map((t) => t.trim())
          .filter(Boolean);
        if (subTokens.length > 1) {
          subTokens.forEach((tok) => {
            const qtySuffixMatch = tok.match(/^(.*?)\s*[xX*]\s*(\d+)$/);
            const cleanName = qtySuffixMatch ? qtySuffixMatch[1].trim() : tok;
            const itemQty = qtySuffixMatch ? Math.max(1, parseInt(qtySuffixMatch[2], 10)) : entryQty;
            const found = matchSingleDrug(cleanName, '', drugs);
            if (found) {
              const unitPrice = Number(found.prices?.[priceType] ?? found.prices?.opd ?? 0);
              matchedMedications.push({
                drugId: found.id,
                drugName: found.name,
                stockCode: found.stockCode,
                quantity: itemQty,
                priceType,
                unitPrice,
                totalPrice: unitPrice * itemQty
              });
            } else {
              missingDrugs.push(cleanName);
            }
          });
        } else {
          missingDrugs.push(entryName || entryCode);
        }
      }
    });
  } else if (!rawDrugText && !rawStockCode) {
    missingDrugs.push('(ไม่ระบุชื่อยา)');
  } else {
    const wholeMatch = matchSingleDrug(rawDrugText, rawStockCode, drugs);
    if (wholeMatch) {
      const unitPrice = Number(wholeMatch.prices?.[priceType] ?? wholeMatch.prices?.opd ?? 0);
      matchedMedications.push({
        drugId: wholeMatch.id,
        drugName: wholeMatch.name,
        stockCode: wholeMatch.stockCode,
        quantity,
        priceType,
        unitPrice,
        totalPrice: unitPrice * quantity
      });
    } else {
      const tokens = rawDrugText
        .split(/[\n;|]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      if (tokens.length === 0) {
        missingDrugs.push(rawStockCode || '(ไม่ระบุชื่อยา)');
      } else {
        tokens.forEach((tok) => {
          const qtySuffixMatch = tok.match(/^(.*?)\s*[xX*]\s*(\d+)$/);
          const cleanName = qtySuffixMatch ? qtySuffixMatch[1].trim() : tok;
          const itemQty = qtySuffixMatch ? Math.max(1, parseInt(qtySuffixMatch[2], 10)) : quantity;
          const found = matchSingleDrug(cleanName, tokens.length === 1 ? rawStockCode : '', drugs);
          if (found) {
            const unitPrice = Number(found.prices?.[priceType] ?? found.prices?.opd ?? 0);
            matchedMedications.push({
              drugId: found.id,
              drugName: found.name,
              stockCode: found.stockCode,
              quantity: itemQty,
              priceType,
              unitPrice,
              totalPrice: unitPrice * itemQty
            });
          } else {
            missingDrugs.push(cleanName);
          }
        });
      }
    }
  }

  const hasOncoDrug = matchedMedications.some((m) => {
    const d = drugs.find((x) => x.id === m.drugId);
    return d?.type === 'Oncology';
  });
  const mode: 'General' | 'Oncology' = hasOncoDrug ? 'Oncology' : 'General';
  const totalAmount = matchedMedications.reduce((sum, m) => sum + m.totalPrice, 0);

  return { matchedMedications, missingDrugs, mode, totalAmount };
}

function reevaluateParsedRows(
  rows: ParsedExcelRow[],
  drugs: Drug[],
  bookings: Booking[]
): ParsedExcelRow[] {
  const seenInFileSignatures = new Map<string, number>();

  return rows.map((row) => {
    const resolvedMeds = resolveMedicationsFromRaw(
      row.rawDrugText,
      row.rawStockCode,
      row.quantity,
      row.priceType,
      drugs,
      row.rawDrugEntries
    );

    const existingByHn = row.hnDigits
      ? bookings.find((b) => !b.cancelStatus?.approved && (b.hn || '').replace(/\D/g, '') === row.hnDigits) ||
        bookings.find((b) => (b.hn || '').replace(/\D/g, '') === row.hnDigits)
      : undefined;
    const firebaseTrustedName = existingByHn?.patientName
      ? normalizePatientNamePrefix(existingByHn.patientName)
      : '';
    const originalExcelName = row.excelOriginalPatientName || normalizePatientNamePrefix(row.patientName);
    const patientName = firebaseTrustedName || originalExcelName;
    const trustedFromFirebase = Boolean(firebaseTrustedName);
    const hn = existingByHn?.hn || row.hn;

    const drugSig =
      resolvedMeds.matchedMedications.length > 0
        ? resolvedMeds.matchedMedications
            .map((m) => `${m.drugId}:${m.quantity}`)
            .sort()
            .join(',')
        : normalizeDrugStr(row.rawDrugText);
    const signature = `${row.hnDigits}__${row.dateOfUse}__${drugSig}__${row.normalizedStatus}`;

    let inFileDuplicateOfRow: number | undefined = undefined;
    if (seenInFileSignatures.has(signature)) {
      inFileDuplicateOfRow = seenInFileSignatures.get(signature);
    } else {
      seenInFileSignatures.set(signature, row.rowNumber);
    }

    let matchedExistingBooking: Booking | undefined = undefined;
    let duplicateReason: string | undefined = undefined;
    if (inFileDuplicateOfRow === undefined && row.hnDigits) {
      const sameDateCandidates = bookings.filter((b) => {
        if (b.cancelStatus?.approved) return false;
        const bHnDigits = (b.hn || '').replace(/\D/g, '');
        return bHnDigits === row.hnDigits && b.dateOfUse === row.dateOfUse;
      });
      if (sameDateCandidates.length > 0) {
        const overlappingMatch = sameDateCandidates.find((b) => {
          const existingDrugIds = new Set((b.medications || []).map((m) => m.drugId));
          return resolvedMeds.matchedMedications.some((m) => existingDrugIds.has(m.drugId));
        });
        const existingMatch = overlappingMatch || sameDateCandidates[0];
        matchedExistingBooking = existingMatch;
        duplicateReason = `วันใช้ยาวันเดียวกันกับข้อมูลใน Firebase (${existingMatch.id}) — ยึดข้อมูลจาก Firebase (HN ${existingMatch.hn} วันที่ ${formatDateToDDMMYYYY(existingMatch.dateOfUse)})`;
      }
    }

    return {
      ...row,
      hn,
      patientName,
      trustedFromFirebase,
      excelOriginalPatientName:
        trustedFromFirebase && originalExcelName && originalExcelName !== patientName
          ? originalExcelName
          : undefined,
      matchedMedications: resolvedMeds.matchedMedications,
      missingDrugs: resolvedMeds.missingDrugs,
      mode: resolvedMeds.mode,
      totalAmount: resolvedMeds.totalAmount,
      inFileDuplicateOfRow,
      matchedExistingBooking,
      duplicateReason
    };
  });
}

function buildBookingPayloadFromParsed(row: ParsedExcelRow): Omit<Booking, 'id' | 'createdAt'> {
  const nowIso = new Date().toISOString();
  const nurseName = row.nurse.trim() || 'ไม่ระบุ';
  const pharmacistName = row.pharmacist.trim() || 'Pharmacist';

  let pharmacistVerification: Booking['pharmacistVerification'] = {
    status: 'Pending',
    verifiedBy: '',
    verifiedAt: ''
  };
  let clerkVerification: Booking['clerkVerification'] = {
    status: 'Pending',
    verifiedBy: '',
    verifiedAt: ''
  };
  let cancelStatus: Booking['cancelStatus'] | undefined = undefined;
  let staffPharmacist = row.pharmacist.trim();

  if (row.normalizedStatus === 'Complete') {
    staffPharmacist = pharmacistName;
    pharmacistVerification = {
      status: 'Verified',
      verifiedBy: pharmacistName,
      verifiedAt: nowIso
    };
    clerkVerification = {
      status: 'Ready-to-use',
      orderedBy: 'แผนกคลังยา (Stock Room)',
      orderedAt: nowIso,
      verifiedBy: 'แผนกคลังยา (Stock Room)',
      verifiedAt: nowIso
    };
  } else if (row.normalizedStatus === 'Purchase') {
    staffPharmacist = pharmacistName;
    pharmacistVerification = {
      status: 'Verified',
      verifiedBy: pharmacistName,
      verifiedAt: nowIso
    };
    clerkVerification = {
      status: 'Accepted',
      orderedBy: 'แผนกคลังยา (Stock Room)',
      orderedAt: nowIso,
      verifiedBy: '',
      verifiedAt: ''
    };
  } else if (row.normalizedStatus === 'Medicine') {
    staffPharmacist = pharmacistName;
    pharmacistVerification = {
      status: 'Verified',
      verifiedBy: pharmacistName,
      verifiedAt: nowIso
    };
    clerkVerification = {
      status: 'Pending',
      verifiedBy: '',
      verifiedAt: ''
    };
  } else if (row.normalizedStatus === 'Cancle') {
    cancelStatus = {
      isRequested: true,
      reason: 'ยกเลิกใช้',
      requestedByName: nurseName,
      requestedAt: nowIso,
      approved: true,
      rejected: false,
      reviewedBy: 'Admin',
      reviewedAt: nowIso
    };
  }

  return {
    bookingDate: row.bookingDate,
    hn: row.hn,
    patientName: row.patientName,
    dateOfUse: row.dateOfUse,
    department: row.department || 'OPD',
    pharmacyLocation: row.pharmacyLocation || '',
    mode: row.mode,
    medications: row.matchedMedications,
    totalAmount: row.totalAmount,
    prescriptionImage: '',
    regimen: row.regimen || '',
    note: row.note || '',
    staff: {
      doctor: row.doctor || '',
      nurse: nurseName,
      pharmacist: staffPharmacist,
      creatorId: 'excel-import',
      creatorName: 'Admin (Excel Import)'
    },
    pharmacistVerification,
    clerkVerification,
    ...(cancelStatus ? { cancelStatus } : {})
  };
}

const EXCEL_DRAFT_STORAGE_KEY = 'rxnexus_excel_import_draft';

interface ExcelImportPanelProps {
  onEditInBookingForm?: () => void;
}

export default function ExcelImportPanel({ onEditInBookingForm }: ExcelImportPanelProps) {
  const {
    currentUser,
    bookings,
    drugs,
    language,
    spawnAlert,
    importBookingsFromExcel,
    adminDuplicateCases,
    addAdminDuplicateCases,
    resolveAdminDuplicateCase,
    clearAdminDuplicateCases
  } = useApp();

  const [parsedRows, setParsedRows] = useState<ParsedExcelRow[]>(() => {
    try {
      const saved = sessionStorage.getItem(EXCEL_DRAFT_STORAGE_KEY);
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      return Array.isArray(parsed?.rows) ? parsed.rows : [];
    } catch {
      return [];
    }
  });
  const [sourceFileName, setSourceFileName] = useState<string>(() => {
    try {
      const saved = sessionStorage.getItem(EXCEL_DRAFT_STORAGE_KEY);
      if (!saved) return '';
      const parsed = JSON.parse(saved);
      return typeof parsed?.fileName === 'string' ? parsed.fileName : '';
    } catch {
      return '';
    }
  });
  const [isImporting, setIsImporting] = useState(false);
  const [showRemoveDupConfirm, setShowRemoveDupConfirm] = useState(false);

  useEffect(() => {
    if (currentUser?.role !== 'Admin') return;
    if (parsedRows.length === 0 || drugs.length === 0) return;

    setParsedRows((prev) => {
      if (prev.length === 0) return prev;
      const next = reevaluateParsedRows(prev, drugs, bookings);
      const changed = next.some((n, i) => {
        const p = prev[i];
        return (
          n.hn !== p.hn ||
          n.patientName !== p.patientName ||
          Boolean(n.trustedFromFirebase) !== Boolean(p.trustedFromFirebase) ||
          n.inFileDuplicateOfRow !== p.inFileDuplicateOfRow ||
          n.matchedExistingBooking?.id !== p.matchedExistingBooking?.id ||
          n.missingDrugs.join('|') !== p.missingDrugs.join('|') ||
          n.matchedMedications.map((m) => `${m.drugId}:${m.quantity}`).join(',') !==
            p.matchedMedications.map((m) => `${m.drugId}:${m.quantity}`).join(',')
        );
      });
      return changed ? next : prev;
    });
  }, [currentUser?.role, drugs, bookings, parsedRows.length]);

  useEffect(() => {
    if (currentUser?.role !== 'Admin') return;
    try {
      if (parsedRows.length === 0) {
        sessionStorage.removeItem(EXCEL_DRAFT_STORAGE_KEY);
      } else {
        const lightweightRows = parsedRows.map((row) => ({
          ...row,
          matchedExistingBooking: row.matchedExistingBooking
            ? { ...row.matchedExistingBooking, prescriptionImage: '' }
            : undefined
        }));
        sessionStorage.setItem(
          EXCEL_DRAFT_STORAGE_KEY,
          JSON.stringify({ fileName: sourceFileName, rows: lightweightRows })
        );
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [parsedRows, sourceFileName, currentUser?.role]);

  const inFileDuplicates = useMemo(
    () => parsedRows.filter((r) => r.inFileDuplicateOfRow !== undefined),
    [parsedRows]
  );

  const dbDuplicates = useMemo(
    () => parsedRows.filter((r) => r.inFileDuplicateOfRow === undefined && !!r.matchedExistingBooking),
    [parsedRows]
  );

  const missingDrugRows = useMemo(
    () => parsedRows.filter((r) => r.missingDrugs.length > 0),
    [parsedRows]
  );

  const readyToImportRows = useMemo(
    () =>
      parsedRows.filter(
        (r) =>
          r.inFileDuplicateOfRow === undefined &&
          !r.matchedExistingBooking &&
          r.missingDrugs.length === 0 &&
          r.matchedMedications.length > 0 &&
          r.patientName.trim().length > 0 &&
          r.hn.trim().length > 0
      ),
    [parsedRows]
  );

  // Strict Admin-only guard
  if (currentUser?.role !== 'Admin') {
    return null;
  }

  const handleEditRowInBookingForm = (row: ParsedExcelRow) => {
    try {
      localStorage.setItem(
        'rxnexus_prefill_excel_row',
        JSON.stringify({
          rowKey: row.rowKey,
          hn: row.hn,
          patientName: row.patientName,
          dateOfUse: row.dateOfUse,
          bookingDate: row.bookingDate,
          department: row.department,
          pharmacyLocation: row.pharmacyLocation,
          priceType: row.priceType,
          doctor: row.doctor,
          nurse: row.nurse,
          pharmacist: row.pharmacist,
          regimen: row.regimen,
          note: row.note,
          matchedMedications: row.matchedMedications,
          missingDrugs: row.missingDrugs,
          rawDrugText: row.rawDrugText,
          quantity: row.quantity,
          normalizedStatus: row.normalizedStatus,
          mode: row.mode
        })
      );
      onEditInBookingForm?.();
    } catch (err) {
      console.error('Failed to store Excel prefill row:', err);
      spawnAlert('ไม่สามารถเปิดหน้าจองยาได้ กรุณาลองใหม่อีกครั้ง', 'error');
    }
  };

  const handleDownloadTemplate = () => {
    const todayDDMMYYYY = formatDateToDDMMYYYY(new Date().toISOString().split('T')[0]);
    const sampleData = [
      {
        HN: '0213000249',
        'Patient Name': 'นาย ทดสอบ ระบบ',
        'Date of Use': todayDDMMYYYY,
        Department: 'Fertility',
        Note: 'นำเข้าจาก Excel',
        'Pharmacy Location': 'Phar IV',
        'Drug Name': drugs[0]?.name || 'Paclitaxel 100mg',
        Qty: 1,
        'Price Type': 'opd',
        Doctor: 'นพ. สมชาย',
        Nurse: '',
        Pharmacist: '',
        Regimen: '',
        Complete: 'On process'
      },
      {
        HN: '02-14-000888',
        'Patient Name': 'นาง ตัวอย่าง ครบถ้วน',
        'Date of Use': todayDDMMYYYY,
        Department: 'Oncology',
        Note: '',
        'Pharmacy Location': 'Phar IV',
        'Drug Name': drugs[1]?.name || drugs[0]?.name || 'Docetaxel 80mg',
        Qty: 2,
        'Price Type': 'opd',
        Doctor: 'พญ. วิภา',
        Nurse: 'พว. สมศรี',
        Pharmacist: '',
        Regimen: '',
        Complete: 'Complete'
      }
    ];
    const ws = XLSX.utils.json_to_sheet(sampleData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'BookingsImport');
    XLSX.writeFile(wb, 'rxnexus_excel_import_template.xlsx');
    spawnAlert(
      language === 'TH' ? 'ดาวน์โหลดไฟล์ตัวอย่าง Excel เรียบร้อยแล้ว' : 'Downloaded Excel template.',
      'success'
    );
  };

  const handleExcelFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const arrayBuf = await file.arrayBuffer();
      const workbook = XLSX.read(arrayBuf, { type: 'array', cellDates: false });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        spawnAlert('ไม่พบข้อมูล Sheet ในไฟล์ Excel', 'error');
        return;
      }

      const rawArrays = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[firstSheetName], {
        header: 1,
        defval: '',
        raw: true
      });

      if (rawArrays.length <= 1) {
        spawnAlert('ไฟล์ Excel ว่างเปล่า ไม่มีแถวข้อมูล', 'warning');
        return;
      }

      const headerRow = rawArrays[0] || [];
      const headers = headerRow.map((h, colIdx) => {
        const txt = String(h ?? '').trim();
        return txt || `__EMPTY_${colIdx}`;
      });

      const dataArrays = rawArrays.slice(1);
      const colFHeaderNorm = normalizeHeader(headers[5] || '');
      const colGHeaderNorm = normalizeHeader(headers[6] || '');
      const isPharmacyHeaderInF =
        colFHeaderNorm.includes('pharmacylocation') ||
        colFHeaderNorm.includes('location') ||
        colFHeaderNorm.includes('ห้องยา');
      const isQtyHeaderInG =
        colGHeaderNorm.includes('qty') ||
        colGHeaderNorm.includes('quantity') ||
        colGHeaderNorm.includes('amount') ||
        colGHeaderNorm.includes('จำนวน');
      const isDrugHeaderInF =
        !isPharmacyHeaderInF &&
        (colFHeaderNorm.includes('drug') ||
          colFHeaderNorm.includes('med') ||
          colFHeaderNorm.includes('item') ||
          colFHeaderNorm.includes('รายการ') ||
          colFHeaderNorm.includes('ชื่อยา'));

      const hasPharmacyValueInFWithDrugInG = dataArrays.some((r) => {
        const fStr = String(r[5] ?? '').trim();
        const gStr = String(r[6] ?? '').trim();
        if (!fStr || !gStr) return false;
        const fCompact = fStr.toLowerCase().replace(/[\s_\-.]+/g, '');
        const fLooksLikePhar = /^(phar(iv|a1|e3|e6|d)|iv|a1|e3|e6|d)$/.test(fCompact);
        const gIsPlainNum = /^\d+(\.\d+)?$/.test(gStr);
        return fLooksLikePhar && !gIsPlainNum && gStr.length > 2;
      });

      // Paired multi-drug mode: F-G (Drug 1 + Qty 1), H-I (Drug 2 + Qty 2), J-K (Drug 3 + Qty 3), ...
      const usePairedMultiDrugColumns =
        !isPharmacyHeaderInF && (isDrugHeaderInF || isQtyHeaderInG || !hasPharmacyValueInFWithDrugInG);

      const isMetadataHeader = (h: string): boolean => {
        if (!h || h.startsWith('__EMPTY_')) return false;
        const hnNorm = normalizeHeader(h);
        return (
          hnNorm.includes('complete') ||
          hnNorm.includes('status') ||
          hnNorm.includes('สถานะ') ||
          hnNorm.includes('nurse') ||
          hnNorm.includes('booker') ||
          hnNorm.includes('requester') ||
          hnNorm.includes('ผู้จอง') ||
          hnNorm.includes('พยาบาล') ||
          hnNorm.includes('doctor') ||
          hnNorm.includes('แพทย์') ||
          hnNorm.includes('pharmacist') ||
          hnNorm.includes('เภสัช') ||
          hnNorm.includes('ห้องยา') ||
          hnNorm.includes('location') ||
          hnNorm.includes('pharmacy') ||
          hnNorm.includes('pricetype') ||
          hnNorm.includes('patienttype') ||
          hnNorm.includes('สิทธิ') ||
          hnNorm.includes('regimen') ||
          hnNorm.includes('สูตร') ||
          hnNorm.includes('note') ||
          hnNorm.includes('remark') ||
          hnNorm.includes('หมายเหตุ') ||
          hnNorm.includes('บันทึก') ||
          hnNorm.includes('department') ||
          hnNorm.includes('dept') ||
          hnNorm.includes('ward') ||
          hnNorm.includes('แผนก') ||
          hnNorm.includes('วอร์ด') ||
          hnNorm.includes('bookingdate') ||
          hnNorm.includes('dateofuse') ||
          hnNorm.includes('วันที่') ||
          hnNorm === 'hn' ||
          hnNorm.includes('patient') ||
          hnNorm.includes('ชื่อผู้ป่วย') ||
          hnNorm.includes('ชื่อคนไข้')
        );
      };

      const todayIso = new Date().toISOString().split('T')[0];
      const seenInFileSignatures = new Map<string, number>();
      const nextRows: ParsedExcelRow[] = [];
      const missingDrugSet = new Set<string>();
      let inFileDupCount = 0;
      let dbDupCount = 0;

      dataArrays.forEach((rowArr, idx) => {
        const rowNumber = idx + 2; // Excel row number (header = row 1)
        const rawRow: Record<string, unknown> = {};
        headers.forEach((h, colIdx) => {
          rawRow[h] = rowArr[colIdx] ?? '';
        });

        const rawHn = findColumnValue(rawRow, ['hn', 'hospitalnumber', 'เลขhn', 'รหัสผู้ป่วย', 'รหัสคนไข้']);
        const rawPatientNameInput = String(
          findColumnValue(rawRow, ['patientname', 'name', 'ชื่อผู้ป่วย', 'ชื่อคนไข้', 'ชื่อนามสกุล', 'ชื่อสกุล', 'ชื่อ']) || ''
        ).trim();
        const normalizedExcelPatientName = normalizePatientNamePrefix(rawPatientNameInput);

        const { formatted: hnFormatted, digits: hnDigits } = formatHNAutoDash(rawHn);

        // Skip completely blank trailing rows
        if (!hnDigits && !normalizedExcelPatientName) return;

        // If this HN already exists in Firebase, trust patient profile from Firebase
        const existingByHn = hnDigits
          ? bookings.find((b) => !b.cancelStatus?.approved && (b.hn || '').replace(/\D/g, '') === hnDigits) ||
            bookings.find((b) => (b.hn || '').replace(/\D/g, '') === hnDigits)
          : undefined;
        const firebaseTrustedName = existingByHn?.patientName
          ? normalizePatientNamePrefix(existingByHn.patientName)
          : '';
        const rawPatientName = firebaseTrustedName || normalizedExcelPatientName;
        const trustedFromFirebase = Boolean(firebaseTrustedName);
        const resolvedHn = existingByHn?.hn || hnFormatted;

        // Always extract Date of Use directly from Column C (index 2) first
        const colCValue = rowArr[2];
        const dateOfUseRaw =
          colCValue !== undefined && colCValue !== null && String(colCValue).trim() !== ''
            ? colCValue
            : findColumnValue(rawRow, ['dateofuse', 'usedate', 'วันที่ใช้ยา', 'วันที่สั่งใช้ยา', 'วันใช้ยา', 'วันที่นัด']);
        const dateOfUse = parseExcelDate(dateOfUseRaw, todayIso);
        const bookingDate = parseExcelDate(
          findColumnValue(rawRow, ['bookingdate', 'วันที่จอง', 'วันที่บันทึก']),
          todayIso
        );
        const isLegacyTemplate =
          (normalizeHeader(headers[4] || '') === 'pharmacylocation' &&
            normalizeHeader(headers[5] || '') === 'drugname') ||
          (normalizeHeader(headers[4] || '') === 'pricetype' &&
            normalizeHeader(headers[5] || '') === 'pharmacylocation');

        const department = String(
          findColumnValue(rawRow, ['department', 'dept', 'ward', 'แผนกที่สั่งใช้ยา', 'แผนก', 'วอร์ด']) || 'OPD'
        ).trim();

        // Extract Pharmacy Location: only pull Column F directly when sheet uses F=Location, G=Drug; otherwise match by header
        const colFValue = !isLegacyTemplate && !usePairedMultiDrugColumns ? rowArr[5] : undefined;
        const rawPharmacyLoc =
          colFValue !== undefined && colFValue !== null && String(colFValue).trim() !== ''
            ? colFValue
            : findColumnValue(rawRow, ['pharmacylocation', 'location', 'ห้องยาที่จองใช้ยา', 'ห้องยาที่จ่ายยา', 'ห้องยา']);
        const pharmacyLocation = normalizePharmacyLocation(rawPharmacyLoc);

        const priceType = normalizePriceType(
          findColumnValue(rawRow, ['pricetype', 'patienttype', 'สิทธิ', 'ประเภทผู้ป่วย'])
        );
        const doctor = String(
          findColumnValue(rawRow, ['doctor', 'dr', 'แพทย์ผู้สั่งยา', 'แพทย์']) || ''
        ).trim();
        const nurseRaw = String(
          findColumnValue(rawRow, ['nurse', 'booker', 'requester', 'ผู้จองยา', 'ผู้จอง', 'พยาบาลผู้จองยา', 'พยาบาล']) || ''
        ).trim();
        const nurse = nurseRaw || 'ไม่ระบุ';
        const pharmacist = String(
          findColumnValue(rawRow, ['pharmacist', 'เภสัชกร', 'ผู้ทวนสอบ', 'ผู้ตรวจสอบ']) || ''
        ).trim();
        const regimen = String(findColumnValue(rawRow, ['regimen', 'สูตรยา']) || '').trim();

        // Extract Note (หมายเหตุ / บันทึกเพิ่มเติม) directly from Column E (index 4) first
        const colEValue = !isLegacyTemplate ? rowArr[4] : undefined;
        const rawNoteValue =
          colEValue !== undefined && colEValue !== null && String(colEValue).trim() !== ''
            ? colEValue
            : findColumnValue(rawRow, ['note', 'remark', 'หมายเหตุ', 'บันทึกเพิ่มเติม']);
        const note = String(rawNoteValue || '')
          .replace(/[\u200B-\u200D\uFEFF]/g, '')
          .trim();
        const rawComplete = String(
          findColumnValue(rawRow, ['complete', 'completestatus', 'status', 'สถานะ', 'state']) || 'On process'
        ).trim();
        const normalizedStatus = normalizeCompleteStatus(rawComplete);

        const rawStockCode = String(
          findColumnValue(rawRow, ['stockcode', 'drugcode', 'รหัสยา']) || ''
        ).trim();
        const fallbackQtyRaw = Number(findColumnValue(rawRow, ['qty', 'quantity', 'amount', 'จำนวน']));
        const fallbackQty = !isNaN(fallbackQtyRaw) && fallbackQtyRaw > 0 ? fallbackQtyRaw : 1;

        const rawDrugEntries: Array<{ name: string; stockCode?: string; quantity: number }> = [];

        if (!isLegacyTemplate && usePairedMultiDrugColumns) {
          // Read paired columns: F-G (5,6), H-I (7,8), J-K (9,10), and subsequent drug/qty pairs
          for (let colIdx = 5; colIdx < rowArr.length; colIdx += 2) {
            const colHeader = headers[colIdx] || '';
            const nextColHeader = headers[colIdx + 1] || '';
            if (isMetadataHeader(colHeader)) break;

            const cellDrug = String(rowArr[colIdx] ?? '')
              .replace(/[\u200B-\u200D\uFEFF]/g, '')
              .trim();
            const cellQtyRaw = rowArr[colIdx + 1];
            const cellQtyStr = String(cellQtyRaw ?? '').trim();
            const cellQtyMatch = cellQtyStr.match(/^\d+(?:\.\d+)?/);
            const cellQtyNum = cellQtyMatch ? Number(cellQtyMatch[0]) : NaN;

            // Beyond J-K (colIdx >= 11), only continue if headers or values clearly look like another Drug + Qty pair
            if (colIdx >= 11) {
              const headerLooksLikeDrug =
                /drug|med|item|ยา|รายการ/i.test(colHeader) ||
                /qty|quantity|amount|จำนวน/i.test(nextColHeader);
              const valueLooksLikeDrugQty =
                cellDrug.length > 1 &&
                (!cellQtyStr || (!isNaN(cellQtyNum) && cellQtyNum > 0)) &&
                !/^(on\s*process|complete|purchase|medicine|cancle|cancel|phar)/i.test(cellDrug);
              if (!headerLooksLikeDrug && !valueLooksLikeDrugQty) {
                break;
              }
            }

            if (cellDrug) {
              const pairQty = !isNaN(cellQtyNum) && cellQtyNum > 0 ? cellQtyNum : 1;
              rawDrugEntries.push({
                name: cellDrug,
                stockCode: colIdx === 5 ? rawStockCode : '',
                quantity: pairQty
              });
            }
          }
        }

        // Fallback single-drug extraction (when F=Location, G=Drug or legacy template or empty paired read)
        let rawDrugText = '';
        if (rawDrugEntries.length > 0) {
          rawDrugText = rawDrugEntries.map((e) => `${e.name} x${e.quantity}`).join('\n');
        } else {
          const colGValue = !isLegacyTemplate && !usePairedMultiDrugColumns ? rowArr[6] : undefined;
          const rawDrugValue =
            colGValue !== undefined && colGValue !== null && String(colGValue).trim() !== ''
              ? colGValue
              : findColumnValue(rawRow, ['drugname', 'medicationname', 'medication', 'medicine', 'drug', 'รายการยา', 'ชื่อยา']);
          rawDrugText = String(rawDrugValue || '')
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .trim();
        }
        const quantity = rawDrugEntries.length > 0 ? rawDrugEntries[0].quantity : fallbackQty;

        const { matchedMedications, missingDrugs, mode, totalAmount } = resolveMedicationsFromRaw(
          rawDrugText,
          rawStockCode,
          quantity,
          priceType,
          drugs,
          rawDrugEntries.length > 0 ? rawDrugEntries : undefined
        );
        missingDrugs.forEach((m) => missingDrugSet.add(m));

        const drugSig =
          matchedMedications.length > 0
            ? matchedMedications.map((m) => `${m.drugId}:${m.quantity}`).sort().join(',')
            : normalizeDrugStr(rawDrugText);
        const signature = `${hnDigits}__${dateOfUse}__${drugSig}__${normalizedStatus}`;

        let inFileDuplicateOfRow: number | undefined = undefined;
        if (seenInFileSignatures.has(signature)) {
          inFileDuplicateOfRow = seenInFileSignatures.get(signature);
          inFileDupCount++;
        } else {
          seenInFileSignatures.set(signature, rowNumber);
        }

        // Check existing database records (NEVER mutate existing records! Same HN + same dateOfUse => trust Firebase)
        let matchedExistingBooking: Booking | undefined = undefined;
        let duplicateReason: string | undefined = undefined;
        if (inFileDuplicateOfRow === undefined && hnDigits) {
          const sameDateCandidates = bookings.filter((b) => {
            if (b.cancelStatus?.approved) return false;
            const bHnDigits = (b.hn || '').replace(/\D/g, '');
            return bHnDigits === hnDigits && b.dateOfUse === dateOfUse;
          });
          if (sameDateCandidates.length > 0) {
            const overlappingMatch = sameDateCandidates.find((b) => {
              const existingDrugIds = new Set((b.medications || []).map((m) => m.drugId));
              return matchedMedications.some((m) => existingDrugIds.has(m.drugId));
            });
            const existingMatch = overlappingMatch || sameDateCandidates[0];
            matchedExistingBooking = existingMatch;
            duplicateReason = `วันใช้ยาวันเดียวกันกับข้อมูลใน Firebase (${existingMatch.id}) — ยึดข้อมูลจาก Firebase (HN ${existingMatch.hn} วันที่ ${formatDateToDDMMYYYY(existingMatch.dateOfUse)})`;
            dbDupCount++;
          }
        }

        nextRows.push({
          rowKey: `excel-row-${idx}-${Date.now()}`,
          rowNumber,
          hn: resolvedHn,
          hnDigits,
          patientName: rawPatientName,
          trustedFromFirebase,
          excelOriginalPatientName:
            trustedFromFirebase && normalizedExcelPatientName && normalizedExcelPatientName !== rawPatientName
              ? normalizedExcelPatientName
              : undefined,
          dateOfUse,
          bookingDate,
          department,
          pharmacyLocation,
          priceType,
          doctor,
          nurse,
          pharmacist,
          regimen,
          note,
          rawComplete,
          normalizedStatus,
          rawDrugText,
          rawStockCode,
          quantity,
          rawDrugEntries: rawDrugEntries.length > 0 ? rawDrugEntries : undefined,
          matchedMedications,
          mode,
          totalAmount,
          missingDrugs,
          inFileDuplicateOfRow,
          matchedExistingBooking,
          duplicateReason
        });
      });

      setParsedRows(nextRows);
      setSourceFileName(file.name);

      if (missingDrugSet.size > 0) {
        spawnAlert(
          `⚠️ แจ้งเตือน Admin: ไม่พบรายการยาในฐานข้อมูล ${missingDrugSet.size} รายการ (${Array.from(missingDrugSet).slice(0, 5).join(', ')}${missingDrugSet.size > 5 ? '...' : ''})`,
          'error'
        );
      }
      if (inFileDupCount > 0) {
        spawnAlert(
          `⚠️ พบข้อมูลซ้ำภายในไฟล์ Excel จำนวน ${inFileDupCount} แถว กรุณาตรวจสอบหรือกด Remove Duplicate ก่อนนำเข้า`,
          'warning'
        );
      }
      if (dbDupCount > 0) {
        spawnAlert(
          `⚠️ พบข้อมูลซ้ำกับรายการเดิมในระบบ ${dbDupCount} รายการ ระบบจะส่งไปยังหน้า Admin Duplicate Review โดยไม่ทับข้อมูลเดิม`,
          'warning'
        );
      }
      if (missingDrugSet.size === 0 && inFileDupCount === 0 && dbDupCount === 0) {
        spawnAlert(
          `อ่านไฟล์ Excel "${file.name}" สำเร็จ ${nextRows.length} รายการ พร้อมนำเข้า!`,
          'success'
        );
      }
    } catch (err: any) {
      console.error('Excel parse error:', err);
      spawnAlert(`ไม่สามารถอ่านไฟล์ Excel ได้: ${err?.message || 'Unknown error'}`, 'error');
    } finally {
      e.target.value = '';
    }
  };

  const executeRemoveInFileDuplicates = () => {
    const removedCount = inFileDuplicates.length;
    setParsedRows((prev) => prev.filter((r) => r.inFileDuplicateOfRow === undefined));
    setShowRemoveDupConfirm(false);
    spawnAlert(
      `ลบข้อมูลที่ซ้ำกันในไฟล์ออกแล้ว ${removedCount} แถว (คงเหลือข้อมูลไม่ซ้ำไว้ครบถ้วน)`,
      'success'
    );
  };

  const handleDeleteParsedRow = (row: ParsedExcelRow) => {
    setParsedRows((prev) => {
      const remaining = prev.filter((item) => item.rowKey !== row.rowKey);
      return drugs.length > 0 ? reevaluateParsedRows(remaining, drugs, bookings) : remaining;
    });
    spawnAlert(
      language === 'TH'
        ? `ลบแถว #${row.rowNumber} (${row.hn || row.patientName || '-'}) ออกจากรายการตรวจสอบแล้ว`
        : `Removed row #${row.rowNumber} from preview.`,
      'info'
    );
  };

  const handleCommitExcelImport = async () => {
    if (inFileDuplicates.length > 0) {
      spawnAlert(
        `⚠️ กรุณากด Remove Duplicate เพื่อจัดการข้อมูลซ้ำภายในไฟล์ (${inFileDuplicates.length} แถว) ก่อนนำเข้า`,
        'warning'
      );
      setShowRemoveDupConfirm(true);
      return;
    }

    if (missingDrugRows.length > 0) {
      const missingList = Array.from(new Set(missingDrugRows.flatMap((r) => r.missingDrugs))).join(', ');
      spawnAlert(
        `⚠️ มีรายการยาที่ไม่มีในระบบ: ${missingList} (ระบบจะข้ามแถวที่ยาไม่ตรง เพื่อไม่ให้ข้อมูลผิดพลาด)`,
        'warning'
      );
    }

    setIsImporting(true);
    try {
      // 1. Send DB duplicates to Admin Duplicate Review queue WITHOUT touching existing DB records
      if (dbDuplicates.length > 0) {
        const newDupCases: DuplicateBookingCase[] = dbDuplicates.map((row) => {
          const ex = row.matchedExistingBooking!;
          const exPhStatus = ex.pharmacistVerification?.status || 'Pending';
          const exClerkStatus = ex.clerkVerification?.status || 'Pending';
          const exMedsSummary = (ex.medications || []).map((m) => `${m.drugName} x${m.quantity}`).join(', ');
          return {
            id: `dup-${Date.now()}-${row.rowNumber}-${Math.random().toString(36).slice(2, 6)}`,
            detectedAt: new Date().toISOString(),
            sourceFileName: sourceFileName || 'Excel Import',
            rowNumber: row.rowNumber,
            reason: row.duplicateReason || 'ซ้ำกับรายการเดิมในระบบ',
            existingBookingId: ex.id,
            existingPatientName: ex.patientName,
            existingHn: ex.hn,
            existingDateOfUse: ex.dateOfUse,
            existingMedicationsSummary: exMedsSummary || '-',
            existingStatusSummary: ex.cancelStatus?.approved
              ? 'Cancelled'
              : `Rx: ${exPhStatus} / Stock: ${exClerkStatus}`,
            incomingBooking: buildBookingPayloadFromParsed(row),
            incomingCompleteStatus: row.normalizedStatus
          };
        });
        addAdminDuplicateCases(newDupCases);
        spawnAlert(
          `ส่งเคสซ้ำกับข้อมูลเดิมในระบบจำนวน ${newDupCases.length} รายการ ไปยังส่วน Admin Duplicate Review แล้ว (ข้อมูลเดิมปลอดภัย 100%)`,
          'warning'
        );
      }

      // 2. Import clean, non-duplicate, drug-matched rows as brand-new bookings
      if (readyToImportRows.length > 0) {
        const payloads = readyToImportRows.map((row) => buildBookingPayloadFromParsed(row));
        const res = await importBookingsFromExcel(payloads);
        if (!res.success) {
          spawnAlert(`นำเข้าไม่สำเร็จ: ${res.error || 'Unknown error'}`, 'error');
          return;
        }
      } else if (dbDuplicates.length === 0) {
        spawnAlert('ไม่มีรายการที่พร้อมนำเข้า (ตรวจสอบรายการยาที่ไม่พบในระบบ)', 'warning');
        return;
      }

      // Keep only missing-drug rows in preview so Admin still sees which drugs need to be added, or clear imported ones
      setParsedRows((prev) => prev.filter((r) => r.missingDrugs.length > 0));
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div className="bg-white p-6 md:p-8 rounded-2xl border border-indigo-200 shadow-sm space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-4">
        <div className="flex items-center gap-3.5">
          <div className="p-3 bg-emerald-50 text-emerald-700 rounded-xl border border-emerald-200">
            <FileSpreadsheet className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-slate-900 tracking-tight flex items-center gap-2">
              <span>{language === 'TH' ? 'นำเข้าข้อมูลการจองยาจากไฟล์ Excel (Admin Only)' : 'Batch Excel Booking Import (Admin Only)'}</span>
              <span className="text-[10px] font-black uppercase bg-indigo-100 text-indigo-800 px-2 py-0.5 rounded-full">
                Admin Exclusive
              </span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              {language === 'TH'
                ? 'รองรับไฟล์ .xlsx / .xls / .csv • เติมขีด HN อัตโนมัติ (0213000249 → 02-13-000249) • จับคู่รายการยาและสถานะ Complete โดยไม่กระทบข้อมูลเดิม'
                : 'Supports .xlsx / .xls / .csv with automatic HN dash formatting, drug matching, status mapping, and safe duplicate review.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{language === 'TH' ? 'โหลดไฟล์ตัวอย่าง Excel' : 'Excel Template'}</span>
          </button>

          <input
            id="admin-excel-upload-input"
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={handleExcelFileChange}
            className="hidden"
          />
          <label
            htmlFor="admin-excel-upload-input"
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm hover:shadow-md cursor-pointer transition-all active:scale-95"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{language === 'TH' ? 'อัปโหลดไฟล์ Excel' : 'Upload Excel File'}</span>
          </label>
        </div>
      </div>

      {/* Status Mapping Reference */}
      <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-[11px]">
        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
          <span className="font-extrabold text-amber-700 block">On process</span>
          <span className="text-slate-500">พยาบาลจองยามาแล้ว (ไม่มีชื่อใส่ &quot;ไม่ระบุ&quot;)</span>
        </div>
        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
          <span className="font-extrabold text-emerald-700 block">Complete</span>
          <span className="text-slate-500">เสร็จสมบูรณ์: Pharmacist + แผนกคลังยา (Stock Room)</span>
        </div>
        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
          <span className="font-extrabold text-indigo-700 block">Purchase</span>
          <span className="text-slate-500">สั่งซื้อสำเร็จ รอจัดส่ง: แผนกคลังยา (Stock Room)</span>
        </div>
        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
          <span className="font-extrabold text-blue-700 block">Medicine</span>
          <span className="text-slate-500">เภสัชกรตรวจสอบแล้ว: ลงชื่อ Pharmacist</span>
        </div>
        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
          <span className="font-extrabold text-rose-700 block">Cancle</span>
          <span className="text-slate-500">ยกเลิกใช้ยา (ระบุเหตุผล: ยกเลิกใช้)</span>
        </div>
      </div>

      {/* Preview & Validation Summary when Excel file is loaded */}
      {parsedRows.length > 0 && (
        <div className="space-y-4 border border-slate-200 rounded-2xl p-4 md:p-5 bg-slate-50/40">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                <span>ไฟล์ที่โหลด: {sourceFileName}</span>
                <span className="text-xs font-mono bg-slate-200 text-slate-700 px-2 py-0.5 rounded-full">
                  ทั้งหมด {parsedRows.length} แถว
                </span>
              </h3>
              <p className="text-xs text-slate-500">
                พร้อมนำเข้า <strong className="text-emerald-700">{readyToImportRows.length}</strong> •{' '}
                ซ้ำในไฟล์ <strong className="text-amber-700">{inFileDuplicates.length}</strong> •{' '}
                ซ้ำกับระบบ <strong className="text-orange-700">{dbDuplicates.length}</strong> •{' '}
                ไม่พบชื่อยา <strong className="text-rose-700">{missingDrugRows.length}</strong>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {inFileDuplicates.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    spawnAlert(
                      `⚠️ แจ้งเตือนก่อนลบ: พบข้อมูลซ้ำในไฟล์ ${inFileDuplicates.length} แถว`,
                      'warning'
                    );
                    setShowRemoveDupConfirm(true);
                  }}
                  className="px-3.5 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove Duplicate ({inFileDuplicates.length})</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setParsedRows([])}
                className="px-3 py-2 bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 rounded-xl text-xs font-bold cursor-pointer"
              >
                ล้างรายการ
              </button>

              <button
                type="button"
                disabled={isImporting || (readyToImportRows.length === 0 && dbDuplicates.length === 0)}
                onClick={handleCommitExcelImport}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {isImporting
                    ? 'กำลังนำเข้า...'
                    : `ยืนยันนำเข้า (${readyToImportRows.length} ใหม่${dbDuplicates.length > 0 ? ` + ส่ง ${dbDuplicates.length} ซ้ำไป Review` : ''})`}
                </span>
              </button>
            </div>
          </div>

          {/* Missing Drug Alert Banner */}
          {missingDrugRows.length > 0 && (
            <div className="bg-rose-50 border-2 border-rose-300 rounded-xl p-3.5 flex items-start gap-3 text-rose-900">
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="text-xs space-y-1">
                <p className="font-extrabold">
                  แจ้งเตือน Admin: พบรายการยาที่ไม่มีอยู่ในฐานข้อมูลยา ({missingDrugRows.length} แถว)
                </p>
                <p className="text-rose-800">
                  รายการที่ไม่มีชื่อยาในฐานข้อมูลจะยังไม่ถูกนำเข้าอัตโนมัติ กรุณาตรวจสอบหรือเพิ่มยาในเมนูคลังยาก่อน:{' '}
                  <span className="font-mono font-bold">
                    {Array.from(new Set(missingDrugRows.flatMap((r) => r.missingDrugs))).join(', ')}
                  </span>
                </p>
              </div>
            </div>
          )}

          {/* In-file Duplicate Alert Banner */}
          {inFileDuplicates.length > 0 && (
            <div className="bg-amber-50 border-2 border-amber-300 rounded-xl p-3.5 flex items-start justify-between gap-3 text-amber-900 flex-wrap">
              <div className="flex items-start gap-2.5 text-xs">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-extrabold">
                    แจ้งเตือน: พบข้อมูลซ้ำกันภายในไฟล์ Excel ({inFileDuplicates.length} แถว)
                  </p>
                  <p className="text-amber-800">
                    กรุณาตรวจสอบหรือกดปุ่ม Remove Duplicate เพื่อลบข้อมูลที่ซ้ำในไฟล์ก่อนดำเนินการนำเข้า
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Parsed Rows Preview Table */}
          <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-80 overflow-y-auto bg-white">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="sticky top-0 bg-slate-100 text-slate-600 uppercase text-[10px] font-extrabold border-b border-slate-200 z-10">
                <tr>
                  <th className="p-2.5">Row</th>
                  <th className="p-2.5">HN (Auto-Dash)</th>
                  <th className="p-2.5">ผู้ป่วย / แผนก</th>
                  <th className="p-2.5">วันที่ใช้ยา (DD/MM/YYYY)</th>
                  <th className="p-2.5">รายการยา</th>
                  <th className="p-2.5">ผู้จอง</th>
                  <th className="p-2.5">สถานะ (Complete)</th>
                  <th className="p-2.5">ผลการตรวจสอบ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {parsedRows.map((r) => (
                  <tr
                    key={r.rowKey}
                    className={
                      r.missingDrugs.length > 0
                        ? 'bg-rose-50/60'
                        : r.inFileDuplicateOfRow !== undefined
                        ? 'bg-amber-50/70'
                        : r.matchedExistingBooking
                        ? 'bg-orange-50/70'
                        : 'hover:bg-slate-50/70'
                    }
                  >
                    <td className="p-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDeleteParsedRow(r)}
                          title={language === 'TH' ? `ลบแถว #${r.rowNumber}` : `Remove row #${r.rowNumber}`}
                          aria-label={language === 'TH' ? `ลบแถว #${r.rowNumber}` : `Remove row #${r.rowNumber}`}
                          className="p-1 rounded-md text-rose-500 hover:text-rose-700 hover:bg-rose-100 border border-transparent hover:border-rose-200 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                        <span>#{r.rowNumber}</span>
                      </div>
                    </td>
                    <td className="p-2.5 font-mono font-bold text-blue-700 whitespace-nowrap">{r.hn || '-'}</td>
                    <td className="p-2.5">
                      <span className="font-bold text-slate-800 block">{normalizePatientNamePrefix(r.patientName) || '-'}</span>
                      {r.trustedFromFirebase && (
                        <span className="inline-block text-[9.5px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.2 rounded mt-0.5">
                          ✓ ยึดชื่อจาก Firebase{r.excelOriginalPatientName ? ` (Excel: ${r.excelOriginalPatientName})` : ''}
                        </span>
                      )}
                      <span className="text-[10px] text-slate-500 block">{r.department} {r.pharmacyLocation ? `• ${r.pharmacyLocation}` : ''}</span>
                      {r.note && (
                        <span className="text-[10px] text-amber-700 block truncate max-w-[220px]" title={r.note}>
                          หมายเหตุ: {r.note}
                        </span>
                      )}
                    </td>
                    <td className="p-2.5 font-mono text-[11px] whitespace-nowrap">{formatDateToDDMMYYYY(r.dateOfUse)}</td>
                    <td className="p-2.5 max-w-[240px]">
                      {r.matchedMedications.length > 0 && (
                        <div className="space-y-0.5">
                          {r.matchedMedications.map((m, i) => (
                            <span key={i} className="block text-[11px] font-semibold text-slate-800 truncate">
                              ✓ {m.drugName} x{m.quantity}
                            </span>
                          ))}
                        </div>
                      )}
                      {r.missingDrugs.length > 0 && (
                        <div className="space-y-1.5 mt-0.5">
                          <span className="text-[11px] font-bold text-rose-700 block">
                            ✗ ไม่พบในระบบ: {r.missingDrugs.join(', ')}
                          </span>
                          {onEditInBookingForm && (
                            <button
                              type="button"
                              onClick={() => handleEditRowInBookingForm(r)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[10px] font-bold shadow-xs transition-all active:scale-95 cursor-pointer"
                            >
                              <Edit className="w-3 h-3" />
                              <span>{language === 'TH' ? 'Edit (แก้ไขในหน้าจองยา)' : 'Edit in Booking Form'}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="p-2.5 text-[11px] font-semibold text-slate-700">{r.nurse}</td>
                    <td className="p-2.5">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-800 border border-slate-200 whitespace-nowrap">
                        {r.normalizedStatus}
                      </span>
                    </td>
                    <td className="p-2.5 text-[11px] font-bold">
                      {r.missingDrugs.length > 0 ? (
                        <span className="text-rose-700">ไม่มีรายการยาในระบบ</span>
                      ) : r.inFileDuplicateOfRow !== undefined ? (
                        <span className="text-amber-700">ซ้ำกับแถว #{r.inFileDuplicateOfRow} ในไฟล์</span>
                      ) : r.matchedExistingBooking ? (
                        <span className="text-orange-700">ยึดข้อมูลจาก Firebase ({r.matchedExistingBooking.id})</span>
                      ) : (
                        <span className="text-emerald-700">✓ พร้อมนำเข้า</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Admin-Only Duplicate Case Review Panel */}
      <div className="border-2 border-amber-200 bg-amber-50/35 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-amber-100 text-amber-800 rounded-lg">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-amber-950 flex items-center gap-2">
                <span>{language === 'TH' ? 'Admin Review Duplicate Case (รายการซ้ำกับข้อมูลเดิม)' : 'Admin Duplicate Case Review'}</span>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-amber-200 text-amber-900">
                  {adminDuplicateCases.length}
                </span>
              </h3>
              <p className="text-xs text-amber-800/80">
                {language === 'TH'
                  ? 'แสดงเฉพาะหน้า User Admin เท่านั้น · ข้อมูลเดิมที่บันทึกไว้ในระบบแล้วจะไม่ถูกลบหรือเขียนทับโดยเด็ดขาด'
                  : 'Visible to Admin only. Existing clinical records are preserved intact and never overwritten.'}
              </p>
            </div>
          </div>

          {adminDuplicateCases.length > 0 && (
            <button
              type="button"
              onClick={() => {
                clearAdminDuplicateCases();
                spawnAlert('ล้างรายการซ้ำที่รอ Review ทั้งหมดแล้ว (ข้อมูลเดิมในระบบปลอดภัย)', 'info');
              }}
              className="px-3 py-1.5 bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>ลบรายการซ้ำทั้งหมด (ไม่ทับของเดิม)</span>
            </button>
          )}
        </div>

        {adminDuplicateCases.length === 0 ? (
          <div className="bg-white/80 border border-amber-200/70 rounded-xl p-5 text-center text-xs text-slate-500 flex flex-col items-center gap-1.5">
            <CopyCheck className="w-6 h-6 text-emerald-500" />
            <span className="font-semibold text-slate-600">
              {language === 'TH' ? 'ไม่มีรายการซ้ำที่รอการตรวจสอบจาก Admin' : 'No duplicate cases pending Admin review.'}
            </span>
          </div>
        ) : (
          <div className="space-y-3">
            {adminDuplicateCases.map((dup) => (
              <div key={dup.id} className="bg-white border border-amber-300 rounded-xl p-4 shadow-3xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                  <span className="text-xs font-extrabold text-amber-900 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600" />
                    <span>{dup.reason}</span>
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">
                    {dup.sourceFileName} (Row #{dup.rowNumber})
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
                    <span className="text-[10px] font-extrabold uppercase text-slate-500 block">
                      ข้อมูลเดิมที่มีอยู่ในระบบ (ปลอดภัย ไม่ถูกแก้ไข)
                    </span>
                    <p className="font-bold text-slate-800">
                      {dup.existingPatientName} • <span className="font-mono text-blue-700">{dup.existingHn}</span>
                    </p>
                    <p className="text-[11px] text-slate-600">
                      รหัสใบจอง: <strong className="font-mono">{dup.existingBookingId}</strong> | วันที่ใช้ยา: {formatDateToDMY(dup.existingDateOfUse)}
                    </p>
                    <p className="text-[11px] text-slate-700">ยา: {dup.existingMedicationsSummary}</p>
                    <p className="text-[10.5px] font-semibold text-emerald-700">สถานะ: {dup.existingStatusSummary}</p>
                  </div>

                  <div className="bg-amber-50/70 border border-amber-200 rounded-lg p-3 space-y-1">
                    <span className="text-[10px] font-extrabold uppercase text-amber-800 block">
                      ข้อมูลใหม่จาก Excel ที่ตรวจพบว่าซ้ำ
                    </span>
                    <p className="font-bold text-slate-900">
                      {dup.incomingBooking.patientName} • <span className="font-mono text-blue-700">{dup.incomingBooking.hn}</span>
                    </p>
                    <p className="text-[11px] text-slate-600">
                      แผนก: {dup.incomingBooking.department} | วันที่ใช้ยา: {formatDateToDMY(dup.incomingBooking.dateOfUse)}
                    </p>
                    <p className="text-[11px] text-slate-700">
                      ยา: {dup.incomingBooking.medications.map((m) => `${m.drugName} x${m.quantity}`).join(', ') || '-'}
                    </p>
                    <p className="text-[10.5px] font-semibold text-amber-800">สถานะ Excel: {dup.incomingCompleteStatus}</p>
                  </div>
                </div>

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => resolveAdminDuplicateCase(dup.id, 'discard')}
                    className="px-3.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>ลบ/ข้ามรายการซ้ำนี้ (เก็บของเดิมไว้)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => resolveAdminDuplicateCase(dup.id, 'import_new')}
                    className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-xs"
                  >
                    <PlusCircle className="w-3.5 h-3.5" />
                    <span>ยืนยันนำเข้าเป็นใบจองใหม่แยกกัน</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Confirmation Alert Modal BEFORE Removing In-File Duplicates */}
      {showRemoveDupConfirm && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-[9999] p-4 animate-fade-in">
          <div className="bg-white rounded-2xl border border-amber-200 shadow-2xl max-w-md w-full overflow-hidden">
            <div className="p-5 bg-amber-50 border-b border-amber-100 flex items-center gap-3">
              <div className="p-2 bg-amber-100 text-amber-700 rounded-lg">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-sm text-amber-950">
                  แจ้งเตือนก่อนลบข้อมูลซ้ำ (Remove Duplicate Alert)
                </h3>
                <p className="text-[11px] text-amber-800">
                  ตรวจพบแถวข้อมูลซ้ำกันในไฟล์ Excel จำนวน {inFileDuplicates.length} แถว
                </p>
              </div>
            </div>

            <div className="p-5 space-y-2.5 text-xs text-slate-600 leading-relaxed">
              <p>
                ระบบพบข้อมูลผู้ป่วย HN, วันที่ใช้ยา, รายการยา และสถานะที่ซ้ำกันภายในไฟล์ Excel ที่อัปโหลดเข้ามา:
              </p>
              <div className="max-h-32 overflow-y-auto bg-slate-50 border border-slate-200 rounded-lg p-2.5 space-y-1 font-mono text-[11px]">
                {inFileDuplicates.map((d) => (
                  <div key={d.rowKey} className="text-amber-800">
                    Row #{d.rowNumber}: {d.hn} ({d.patientName}) — ซ้ำกับ Row #{d.inFileDuplicateOfRow}
                  </div>
                ))}
              </div>
              <p className="font-semibold text-slate-700">
                ยืนยันลบเฉพาะแถวที่ซ้ำออก (คงแถวแรกไว้) โดยไม่กระทบข้อมูลเดิมในระบบใช่หรือไม่?
              </p>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRemoveDupConfirm(false)}
                className="px-4 py-2 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={executeRemoveInFileDuplicates}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold shadow-sm cursor-pointer"
              >
                ยืนยันลบรายการซ้ำ ({inFileDuplicates.length} แถว)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
