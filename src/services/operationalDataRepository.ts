/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * FLOWTYM RMS — DÉPÔT CENTRALISÉ DES DONNÉES D'EXPLOITATION HÔTELIÈRE (D-EDGE CRS, PMS NIGHT AUDIT, HISTORIQUE)
 * Parse, valide, centralise et persiste les fichiers Excel/CSV internes importés par l'établissement
 * (stock restant, OTB, taux d'occupation, BAR actuel, ADR net, CA hébergement, pickup, lead time).
 */

import * as XLSX from 'xlsx';
import { Hotel } from '../types';
import { HistoricalDailyRecord } from '../types/historicalData';

export type OperationalSourceType = 'dedge' | 'pms' | 'historical' | 'dedge_planning';

export interface OperationalDailyRecord {
  id: string;
  hotelId: string;
  dateStr: string;
  sourceType: OperationalSourceType;
  fileName: string;
  uploadedAt: string;

  // Capacité & Occupation
  totalRooms: number | null;
  roomsSoldOtb: number | null;
  remainingRooms: number | null;
  occupancyPercent: number | null;

  // Pricing & Restrictions
  currentBarEur: number | null;
  minStay: number | null;
  stopSell: boolean | null;

  // Revenus & Performance
  adrNetEur: number | null;
  revparEur: number | null;
  bookedAccommodationRevenue: number | null;
  netAccommodationRevenue: number | null;
  cancelledRevenue: number | null;
  cancellationRatePercent: number | null;
  cancellationsCount: number | null;

  // Dynamique Pickup & Lead time
  pickup1d: number | null;
  pickup3d: number | null;
  pickup7d: number | null;
  pickup14d: number | null;
  leadTimeDaysAvg: number | null;

  // Contexte optionnel présent dans le fichier
  eventName?: string;
}

export interface OperationalUploadBatch {
  batchId: string;
  hotelId: string;
  sourceType: OperationalSourceType;
  fileName: string;
  uploadedAt: string;
  rowCount: number;
  dateRange: string;
  headers: string[];
}

export interface OperationalParseResult {
  sourceType: OperationalSourceType;
  fileName: string;
  dateRange: string;
  headers: string[];
  previewRows: string[][];
  records: OperationalDailyRecord[];
}

const OP_RECORDS_PREFIX = 'flowtym_operational_records_v1_';
const OP_BATCHES_PREFIX = 'flowtym_operational_batches_v1_';
const opMemoryStore = new Map<string, string>();

function opStorageGet(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key);
  } catch {
    // ignore
  }
  return opMemoryStore.get(key) ?? null;
}

function opStorageSet(key: string, val: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, val);
  } catch {
    // ignore
  }
  opMemoryStore.set(key, val);
}

function opStorageRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  } catch {
    // ignore
  }
  opMemoryStore.delete(key);
}

export function getOperationalRecords(hotelId: string = 'hotel-opera'): OperationalDailyRecord[] {
  try {
    const raw = opStorageGet(`${OP_RECORDS_PREFIX}${hotelId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getOperationalRecordMap(hotelId: string = 'hotel-opera'): Map<string, OperationalDailyRecord> {
  const list = getOperationalRecords(hotelId);
  const map = new Map<string, OperationalDailyRecord>();
  for (const r of list) {
    if (r?.dateStr) map.set(r.dateStr, r);
  }
  return map;
}

export function getOperationalRecordForDate(
  hotelId: string,
  dateStr: string
): OperationalDailyRecord | null {
  const list = getOperationalRecords(hotelId);
  return list.find((r) => r.dateStr === dateStr) || null;
}

export function getOperationalUploadBatches(hotelId: string = 'hotel-opera'): OperationalUploadBatch[] {
  try {
    const raw = opStorageGet(`${OP_BATCHES_PREFIX}${hotelId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getOperationalDataSignature(hotelId: string = 'hotel-opera'): string {
  const batches = getOperationalUploadBatches(hotelId);
  const latest = batches[0];
  const count = getOperationalRecords(hotelId).length;
  return latest ? `${latest.batchId}:${latest.uploadedAt}:${count}` : `none:${count}`;
}

function emitOperationalUpdate(hotelId: string, domain: 'import' | 'inventory' | 'reservations', fileName: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('flowtym:rms-data-updated', {
      detail: {
        hotelId,
        domain,
        fileName,
        timestamp: new Date().toISOString(),
      },
    })
  );
}

/**
 * Fusionne de nouveaux enregistrements D-EDGE/PMS/Historique avec la base opérationnelle existante de l'hôtel.
 * Ne détruit pas les champs remplis par une autre source (ex: D-EDGE BAR + PMS Pickup s'enrichissent mutuellement).
 */
export function saveOperationalRecords(
  hotelId: string,
  records: OperationalDailyRecord[],
  meta: {
    sourceType: OperationalSourceType;
    fileName: string;
    dateRange: string;
    headers?: string[];
  },
  options?: { silent?: boolean }
): OperationalDailyRecord[] {
  const existing = getOperationalRecords(hotelId);
  const map = new Map<string, OperationalDailyRecord>();
  existing.forEach((r) => map.set(r.dateStr, r));

  for (const incoming of records) {
    if (!incoming.dateStr) continue;
    const prev = map.get(incoming.dateStr);
    if (!prev) {
      map.set(incoming.dateStr, incoming);
    } else {
      map.set(incoming.dateStr, {
        ...prev,
        ...incoming,
        totalRooms: incoming.totalRooms ?? prev.totalRooms,
        roomsSoldOtb: incoming.roomsSoldOtb ?? prev.roomsSoldOtb,
        remainingRooms: incoming.remainingRooms ?? prev.remainingRooms,
        occupancyPercent: incoming.occupancyPercent ?? prev.occupancyPercent,
        currentBarEur: incoming.currentBarEur ?? prev.currentBarEur,
        minStay: incoming.minStay ?? prev.minStay,
        stopSell: incoming.stopSell ?? prev.stopSell,
        adrNetEur: incoming.adrNetEur ?? prev.adrNetEur,
        revparEur: incoming.revparEur ?? prev.revparEur,
        bookedAccommodationRevenue: incoming.bookedAccommodationRevenue ?? prev.bookedAccommodationRevenue,
        netAccommodationRevenue: incoming.netAccommodationRevenue ?? prev.netAccommodationRevenue,
        cancelledRevenue: incoming.cancelledRevenue ?? prev.cancelledRevenue,
        cancellationRatePercent: incoming.cancellationRatePercent ?? prev.cancellationRatePercent,
        cancellationsCount: incoming.cancellationsCount ?? prev.cancellationsCount,
        pickup1d: incoming.pickup1d ?? prev.pickup1d,
        pickup3d: incoming.pickup3d ?? prev.pickup3d,
        pickup7d: incoming.pickup7d ?? prev.pickup7d,
        pickup14d: incoming.pickup14d ?? prev.pickup14d,
        leadTimeDaysAvg: incoming.leadTimeDaysAvg ?? prev.leadTimeDaysAvg,
        eventName: incoming.eventName || prev.eventName,
      });
    }
  }

  const merged = Array.from(map.values()).sort((a, b) => a.dateStr.localeCompare(b.dateStr));
  opStorageSet(`${OP_RECORDS_PREFIX}${hotelId}`, JSON.stringify(merged));

  const batch: OperationalUploadBatch = {
    batchId: `op-${meta.sourceType}-${Date.now()}`,
    hotelId,
    sourceType: meta.sourceType,
    fileName: meta.fileName,
    uploadedAt: new Date().toISOString(),
    rowCount: records.length,
    dateRange: meta.dateRange,
    headers: meta.headers || [],
  };
  const nextBatches = [batch, ...getOperationalUploadBatches(hotelId)].slice(0, 30);
  opStorageSet(`${OP_BATCHES_PREFIX}${hotelId}`, JSON.stringify(nextBatches));

  if (!options?.silent) {
    emitOperationalUpdate(hotelId, 'import', meta.fileName);
  }
  return merged;
}

export function clearOperationalRecords(hotelId: string): void {
  opStorageRemove(`${OP_RECORDS_PREFIX}${hotelId}`);
  opStorageRemove(`${OP_BATCHES_PREFIX}${hotelId}`);
  emitOperationalUpdate(hotelId, 'import', 'reset');
}

function normCol(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function detectCsvDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/)[0] || '';
  const semi = (firstLine.match(/;/g) || []).length;
  const comma = (firstLine.match(/,/g) || []).length;
  const tab = (firstLine.match(/\t/g) || []).length;
  if (semi >= comma && semi >= tab) return ';';
  if (tab >= comma && tab >= semi) return '\t';
  return ',';
}

function parseDateFlexible(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getFullYear();
    const m = String(raw.getMonth() + 1).padStart(2, '0');
    const d = String(raw.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof raw === 'number' && raw > 30000 && raw < 70000) {
    const parsed = new Date(Math.round((raw - 25569) * 86400 * 1000));
    if (!Number.isNaN(parsed.getTime())) {
      const y = parsed.getUTCFullYear();
      const m = String(parsed.getUTCMonth() + 1).padStart(2, '0');
      const d = String(parsed.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
  }
  const str = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  const ymd = str.match(/^(\d{4})[\/\.-](\d{1,2})[\/\.-](\d{1,2})/);
  if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  const dmy = str.match(/^(\d{1,2})[\/\.-](\d{1,2})[\/\.-](\d{4})/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  return null;
}

function parseNumberFlexible(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  const str = String(raw).trim();
  if (!str || str === '-' || str === '—' || /^n\/?[ad]$/i.test(str)) return null;
  const cleaned = str
    .replace(/[€$£%\s\u00a0\u202f]/g, '')
    .replace(/eur/gi, '')
    .replace(',', '.');
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : null;
}

function parsePercentFlexible(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const hadPctSymbol = typeof raw === 'string' && raw.includes('%');
  const num = parseNumberFlexible(raw);
  if (num === null) return null;
  if (!hadPctSymbol && num > 0 && num <= 1) {
    return Math.round(num * 1000) / 10;
  }
  return Math.round(Math.min(100, Math.max(0, num)) * 10) / 10;
}

function parseBoolFlexible(raw: unknown): boolean | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'boolean') return raw;
  const s = String(raw).trim().toLowerCase();
  if (['oui', 'yes', 'true', '1', 'actif', 'closed', 'stop'].includes(s)) return true;
  if (['non', 'no', 'false', '0', 'inactif', 'open'].includes(s)) return false;
  return null;
}

/**
 * Parse un fichier Excel ou CSV D-EDGE CRS ou PMS Night Audit en lignes opérationnelles journalières.
 */
export function parseOperationalSpreadsheetFile(
  buffer: ArrayBuffer,
  fileName: string,
  sourceType: 'dedge' | 'pms',
  hotel?: Hotel
): OperationalParseResult {
  let wb: XLSX.WorkBook;
  if (fileName.toLowerCase().endsWith('.csv')) {
    const decoder = new TextDecoder('utf-8');
    const text = decoder.decode(new Uint8Array(buffer));
    const delimiter = detectCsvDelimiter(text);
    wb = XLSX.read(text, { type: 'string', FS: delimiter, cellDates: true });
  } else {
    wb = XLSX.read(buffer, { type: 'array', cellDates: true });
  }

  const firstSheet = wb.Sheets[wb.SheetNames[0]];
  const matrix = XLSX.utils.sheet_to_json<any[]>(firstSheet, { header: 1, defval: '' }) as any[][];
  const nonEmptyRows = matrix.filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? '').trim() !== ''));

  if (nonEmptyRows.length < 2) {
    throw new Error('Le fichier ne contient pas suffisamment de lignes exploitables.');
  }

  // Trouver la ligne d'en-tête
  let headerRowIdx = nonEmptyRows.findIndex((r) =>
    r.some((c) => /date|stay|sejour|occupation|tarif|bar|adr|stock|otb|pickup/i.test(String(c || '')))
  );
  if (headerRowIdx < 0) headerRowIdx = 0;

  const rawHeaders = nonEmptyRows[headerRowIdx].map((h, i) => String(h ?? '').trim() || `Col_${i + 1}`);
  const normHeaders = rawHeaders.map(normCol);

  const findCol = (patterns: RegExp[]): number =>
    normHeaders.findIndex((nh, idx) => patterns.some((p) => p.test(nh) || p.test(rawHeaders[idx].toLowerCase())));

  const dateCol = findCol([/^date/, /datesejour/, /staydate/, /arrival/]);
  const totalRoomsCol = findCol([/chambrestotal/, /totalrooms/, /capacite/, /commercialisables/, /physicalrooms/]);
  const roomsSoldCol = findCol([/chambresvendues/, /chambresoccupees/, /roomssold/, /nbvendues/, /otbrooms/, /nuitesvendues/]);
  const remainingCol = findCol([/stockdisponible/, /stockrestant/, /leftforsale/, /remaining/, /^dispo/, /chambresdisponibles/, /available/]);
  const occCol = findCol([/tauxoccupation/, /tauxd?occupation/, /occupancy/, /^occ(pct|percent)?$/]);
  const barCol = findCol([/tarifbar/, /publicbar/, /^bar/, /tarifpublic/, /tarifactuel/, /prixbar/, /rateeur/, /^price/]);
  const minStayCol = findCol([/minstay/, /minlos/, /dureemin/]);
  const stopSellCol = findCol([/stopsell/, /fermeture/]);
  const adrCol = findCol([/^adr/, /prixmoyen/, /adrmoyen/, /adrportefeuille/, /adrnet/, /adrht/]);
  const revparCol = findCol([/revpar/]);
  const netRevCol = findCol([/cahebergement/, /revenunet/, /netrevenue/, /accommodationrevenue/, /^ca(ht|net)?$/]);
  const pickup1dCol = findCol([/pickup24h/, /pickup1d/, /pickup1j/, /pickupj1/]);
  const pickup3dCol = findCol([/pickup72h/, /pickup3d/, /pickup3j/]);
  const pickup7dCol = findCol([/pickup7j/, /pickup7d/]);
  const pickup14dCol = findCol([/pickup14j/, /pickup14d/]);
  const cancelCountCol = findCol([/annulations/, /cancellations/]);
  const cancelRateCol = findCol([/tauxannulation/, /cancellationrate/]);
  const leadTimeCol = findCol([/leadtime/, /delaimoyen/]);
  const eventCol = findCol([/evenement/, /^event/, /nomdelevenement/]);

  const hotelCapacity = hotel?.roomCount || 45;
  const nowIso = new Date().toISOString();
  const records: OperationalDailyRecord[] = [];
  const dataRows = nonEmptyRows.slice(headerRowIdx + 1);

  for (const row of dataRows) {
    const dStr = parseDateFlexible(row[dateCol >= 0 ? dateCol : 0]);
    if (!dStr) continue;

    const rawTotal = totalRoomsCol >= 0 ? parseNumberFlexible(row[totalRoomsCol]) : null;
    const totalRooms = rawTotal && rawTotal > 0 ? Math.round(rawTotal) : hotelCapacity;

    let roomsSold = roomsSoldCol >= 0 ? parseNumberFlexible(row[roomsSoldCol]) : null;
    let remaining = remainingCol >= 0 ? parseNumberFlexible(row[remainingCol]) : null;
    let occPct = occCol >= 0 ? parsePercentFlexible(row[occCol]) : null;

    if (roomsSold !== null) roomsSold = Math.max(0, Math.round(roomsSold));
    if (remaining !== null) remaining = Math.max(0, Math.round(remaining));

    // Compléter les grandeurs mathématiques exactes si 2 sur 3 ou % sont présents
    if (roomsSold === null && remaining !== null) {
      roomsSold = Math.max(0, totalRooms - remaining);
    } else if (roomsSold === null && occPct !== null) {
      roomsSold = Math.round((totalRooms * occPct) / 100);
    }
    if (remaining === null && roomsSold !== null) {
      remaining = Math.max(0, totalRooms - roomsSold);
    }
    if (occPct === null && roomsSold !== null && totalRooms > 0) {
      occPct = Math.round(Math.min(100, Math.max(0, (roomsSold / totalRooms) * 100)) * 10) / 10;
    }

    const barVal = barCol >= 0 ? parseNumberFlexible(row[barCol]) : null;
    const adrVal = adrCol >= 0 ? parseNumberFlexible(row[adrCol]) : null;
    let revparVal = revparCol >= 0 ? parseNumberFlexible(row[revparCol]) : null;
    let netRevVal = netRevCol >= 0 ? parseNumberFlexible(row[netRevCol]) : null;

    if (netRevVal === null && adrVal !== null && roomsSold !== null) {
      netRevVal = Math.round(adrVal * roomsSold);
    }
    if (revparVal === null && netRevVal !== null && totalRooms > 0) {
      revparVal = Math.round((netRevVal / totalRooms) * 10) / 10;
    } else if (revparVal === null && adrVal !== null && occPct !== null) {
      revparVal = Math.round(adrVal * (occPct / 100) * 10) / 10;
    }

    const minStayVal = minStayCol >= 0 ? parseNumberFlexible(row[minStayCol]) : null;
    const stopSellVal = stopSellCol >= 0 ? parseBoolFlexible(row[stopSellCol]) : null;
    const pickup1d = pickup1dCol >= 0 ? parseNumberFlexible(row[pickup1dCol]) : null;
    const pickup3d = pickup3dCol >= 0 ? parseNumberFlexible(row[pickup3dCol]) : null;
    const pickup7d = pickup7dCol >= 0 ? parseNumberFlexible(row[pickup7dCol]) : null;
    const pickup14d = pickup14dCol >= 0 ? parseNumberFlexible(row[pickup14dCol]) : null;
    const cancellationsCount = cancelCountCol >= 0 ? parseNumberFlexible(row[cancelCountCol]) : null;
    const cancellationRatePercent = cancelRateCol >= 0 ? parsePercentFlexible(row[cancelRateCol]) : null;
    const leadTimeDaysAvg = leadTimeCol >= 0 ? parseNumberFlexible(row[leadTimeCol]) : null;
    const eventName = eventCol >= 0 ? String(row[eventCol] ?? '').trim() || undefined : undefined;

    records.push({
      id: `op-${hotel?.id || 'hotel'}-${dStr}`,
      hotelId: hotel?.id || 'hotel-opera',
      dateStr: dStr,
      sourceType,
      fileName,
      uploadedAt: nowIso,
      totalRooms,
      roomsSoldOtb: roomsSold,
      remainingRooms: remaining,
      occupancyPercent: occPct,
      currentBarEur: barVal !== null ? Math.round(barVal) : null,
      minStay: minStayVal !== null ? Math.max(1, Math.round(minStayVal)) : null,
      stopSell: stopSellVal,
      adrNetEur: adrVal !== null ? Math.round(adrVal * 10) / 10 : null,
      revparEur: revparVal,
      bookedAccommodationRevenue: netRevVal,
      netAccommodationRevenue: netRevVal,
      cancelledRevenue: null,
      cancellationRatePercent,
      cancellationsCount: cancellationsCount !== null ? Math.round(cancellationsCount) : null,
      pickup1d: pickup1d !== null ? Math.round(pickup1d) : null,
      pickup3d: pickup3d !== null ? Math.round(pickup3d) : null,
      pickup7d: pickup7d !== null ? Math.round(pickup7d) : null,
      pickup14d: pickup14d !== null ? Math.round(pickup14d) : null,
      leadTimeDaysAvg: leadTimeDaysAvg !== null ? Math.round(leadTimeDaysAvg) : null,
      eventName,
    });
  }

  if (records.length === 0) {
    throw new Error('Aucune date valide détectée dans ce fichier.');
  }

  records.sort((a, b) => a.dateStr.localeCompare(b.dateStr));

  const formatFr = (iso: string) => {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  };
  const dateRange = `${formatFr(records[0].dateStr)} — ${formatFr(records[records.length - 1].dateStr)}`;

  const displayHeaders = rawHeaders.slice(0, 9);
  const previewRows = dataRows.slice(0, 12).map((r) =>
    displayHeaders.map((_, idx) => {
      const val = r[idx];
      if (val instanceof Date && !Number.isNaN(val.getTime())) {
        return parseDateFlexible(val) || '';
      }
      return String(val ?? '');
    })
  );

  return {
    sourceType,
    fileName,
    dateRange,
    headers: displayHeaders,
    previewRows,
    records,
  };
}

/**
 * Convertit des enregistrements historiques importés par l'utilisateur en enregistrements opérationnels.
 */
export function saveOperationalRecordsFromHistorical(
  hotelId: string,
  histRecords: HistoricalDailyRecord[],
  fileName: string
): void {
  if (!histRecords.length) return;
  const nowIso = new Date().toISOString();
  const converted: OperationalDailyRecord[] = histRecords.map((h) => ({
    id: `op-hist-${hotelId}-${h.dateStr}`,
    hotelId,
    dateStr: h.dateStr,
    sourceType: 'historical',
    fileName,
    uploadedAt: nowIso,
    totalRooms: h.totalMarketableRooms,
    roomsSoldOtb: h.roomsSold,
    remainingRooms: Math.max(0, h.availableRoomsForSale - h.roomsSold),
    occupancyPercent: h.occupancyPercent,
    currentBarEur: h.publicBarEur ? Math.round(h.publicBarEur) : Math.round(h.adrNetEur),
    minStay: h.appliedMinStay ?? 1,
    stopSell: false,
    adrNetEur: h.adrNetEur,
    revparEur: h.revparEur,
    bookedAccommodationRevenue: h.accommodationRevenueEur,
    netAccommodationRevenue: h.accommodationRevenueEur,
    cancelledRevenue: null,
    cancellationRatePercent: h.cancellationRatePercent ?? 0,
    cancellationsCount: h.cancellationsCount ?? 0,
    pickup1d: h.pickupJ1toArrival ?? h.pickupJ3toJ1 ?? null,
    pickup3d: h.pickupJ3toJ1 ?? null,
    pickup7d: h.pickupJ7toJ3 ?? null,
    pickup14d: h.pickupJ14toJ7 ?? null,
    leadTimeDaysAvg: h.avgLeadTimeDays ?? null,
    eventName: h.eventName,
  }));
  const sorted = [...converted].sort((a, b) => a.dateStr.localeCompare(b.dateStr));
  saveOperationalRecords(
    hotelId,
    sorted,
    {
      sourceType: 'historical',
      fileName,
      dateRange: `${sorted[0].dateStr} — ${sorted[sorted.length - 1].dateStr}`,
    },
    { silent: true }
  );
}
