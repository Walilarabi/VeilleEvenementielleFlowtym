/**
 * Réconciliation des sources : contrôle, jamais fusion.
 *
 * Trois contrôles, tous en lecture, à l'instant asOf :
 * 1. réservations : une réservation vue par un channel manager (D-EDGE…) et par
 *    le PMS de référence doit avoir le même statut, les mêmes dates et le même
 *    nombre de chambres ; une réservation introuvable dans le PMS est signalée ;
 * 2. carnet : le carnet tiré des réservations du PMS de référence comparé aux
 *    photos de carnet déclarées par une autre source (planning, saisie) ;
 * 3. tarifs concurrents : même concurrent, même nuitée, deux sources, relevés
 *    proches dans le temps, écart de prix au-delà d'une tolérance.
 *
 * Fonctions pures. Rien n'est corrigé automatiquement : un écart est une
 * question posée à un humain (DATA_RECONCILIATION.md).
 */
import { currentStates, type ReservationEventRow } from "../importedData.ts";

export type Severity = "high" | "medium" | "low";

export interface ReservationDiscrepancy {
  kind: "status_conflict" | "dates_conflict" | "rooms_conflict" | "missing_in_reference";
  severity: Severity;
  partialSource: string;
  partialReservation: string;
  referenceReservation: string | null;
  detail: string;
}

export interface ReservationReconciliation {
  referenceSource: string | null;
  partialReservations: number;
  matched: number;
  discrepancies: ReservationDiscrepancy[];
}

const norm = (v: string | null | undefined) => (v ?? "").trim().toLowerCase();
const ACTIVE = new Set(["confirmed", "checked_out", "tentative"]);

/**
 * Rapprochement par référence canal, avec la même règle que
 * importedData.buildReservationSourceReport (un test vérifie que les deux
 * comptent les mêmes réservations retrouvées) : le numéro ou la référence canal
 * de la réservation partielle doit égaler la référence canal (ou, pour la
 * référence canal partielle, le numéro) d'une réservation de la source de référence.
 */
export function reconcileReservations(events: ReservationEventRow[], asOf: string, referenceSource: string | null): ReservationReconciliation {
  const atMs = Date.parse(asOf);
  if (!Number.isFinite(atMs)) throw new Error("asOf must be an ISO timestamp");
  const states = [...currentStates(events, atMs).values()];
  if (!referenceSource) return { referenceSource: null, partialReservations: 0, matched: 0, discrepancies: [] };
  const ref = states.filter((s) => s.source_system === referenceSource);
  const byChannelRef = new Map<string, ReservationEventRow>(), byExternalId = new Map<string, ReservationEventRow>();
  for (const s of ref) {
    if (norm(s.channel_reference)) byChannelRef.set(norm(s.channel_reference), s);
    byExternalId.set(norm(s.external_reservation_id), s);
  }
  const partial = states.filter((s) => s.source_system !== referenceSource);
  const discrepancies: ReservationDiscrepancy[] = [];
  let matched = 0;
  for (const p of partial) {
    const ext = norm(p.external_reservation_id), ch = norm(p.channel_reference);
    const r = (ext && byChannelRef.get(ext)) || (ch && (byChannelRef.get(ch) ?? byExternalId.get(ch))) || null;
    const base = { partialSource: p.source_system, partialReservation: p.external_reservation_id };
    if (!r) {
      // Une annulation absente du PMS n'est pas une anomalie de carnet ; une réservation active l'est.
      if (ACTIVE.has(p.status)) {
        discrepancies.push({ kind: "missing_in_reference", severity: "high", ...base, referenceReservation: null,
          detail: `Réservation ${p.status} chez ${p.source_system} introuvable dans ${referenceSource} (arrivée ${p.arrival_date})` });
      }
      continue;
    }
    matched++;
    const refBase = { ...base, referenceReservation: r.external_reservation_id };
    const pActive = ACTIVE.has(p.status), rActive = ACTIVE.has(r.status);
    if (pActive !== rActive) {
      discrepancies.push({ kind: "status_conflict", severity: "high", ...refBase,
        detail: `${p.source_system} : ${p.status} ; ${referenceSource} : ${r.status}` });
    }
    if (p.arrival_date !== r.arrival_date || p.departure_date !== r.departure_date) {
      discrepancies.push({ kind: "dates_conflict", severity: pActive && rActive ? "high" : "low", ...refBase,
        detail: `${p.source_system} : ${p.arrival_date} → ${p.departure_date} ; ${referenceSource} : ${r.arrival_date} → ${r.departure_date}` });
    }
    const pr = Number(p.rooms_count ?? 1), rr = Number(r.rooms_count ?? 1);
    if (pr !== rr) {
      discrepancies.push({ kind: "rooms_conflict", severity: "medium", ...refBase,
        detail: `${p.source_system} : ${pr} chambre(s) ; ${referenceSource} : ${rr}` });
    }
  }
  return { referenceSource, partialReservations: partial.length, matched, discrepancies };
}

export interface OnTheBooksObservation {
  stay_date: string;
  rooms_otb: number;
  snapshot_at: string;
  source_system: string;
}

export interface OnTheBooksDiscrepancy {
  stayDate: string;
  severity: Severity;
  referenceSource: string;
  referenceRooms: number;
  referenceAt: string;
  otherSource: string;
  otherRooms: number;
  otherAt: string;
  differenceRooms: number;
}

/**
 * Compare, nuitée par nuitée, la dernière photo de la source de référence et la
 * dernière photo de chaque autre source, si elles sont espacées de moins de
 * maxGapHours (sinon l'écart peut être du pickup, pas une erreur).
 * Tolérance : max(1 chambre, tolerancePctOfCapacity % de la capacité).
 */
export function reconcileOnTheBooks(
  reference: OnTheBooksObservation[],
  others: OnTheBooksObservation[],
  options: { capacity: number | null; tolerancePctOfCapacity?: number; maxGapHours?: number },
): OnTheBooksDiscrepancy[] {
  const latest = (rows: OnTheBooksObservation[]) => {
    const m = new Map<string, OnTheBooksObservation>();
    for (const r of rows) {
      const k = `${r.source_system}|${r.stay_date}`;
      const p = m.get(k);
      if (!p || Date.parse(p.snapshot_at) < Date.parse(r.snapshot_at)) m.set(k, r);
    }
    return [...m.values()];
  };
  const refByDate = new Map(latest(reference).map((r) => [r.stay_date, r]));
  const tolerance = Math.max(1, ((options.tolerancePctOfCapacity ?? 2) / 100) * (options.capacity ?? 0));
  const maxGapMs = (options.maxGapHours ?? 24) * 3_600_000;
  const out: OnTheBooksDiscrepancy[] = [];
  for (const o of latest(others)) {
    const r = refByDate.get(o.stay_date);
    if (!r || r.source_system === o.source_system) continue;
    if (Math.abs(Date.parse(r.snapshot_at) - Date.parse(o.snapshot_at)) > maxGapMs) continue;
    const diff = o.rooms_otb - r.rooms_otb;
    if (Math.abs(diff) <= tolerance) continue;
    out.push({
      stayDate: o.stay_date, severity: Math.abs(diff) > 3 * tolerance ? "high" : "medium",
      referenceSource: r.source_system, referenceRooms: r.rooms_otb, referenceAt: r.snapshot_at,
      otherSource: o.source_system, otherRooms: o.rooms_otb, otherAt: o.snapshot_at, differenceRooms: diff,
    });
  }
  return out.sort((a, b) => a.stayDate.localeCompare(b.stayDate) || a.otherSource.localeCompare(b.otherSource));
}

export interface CompetitorRateObservation {
  competitor_id: string;
  stay_date: string;
  rate_amount: number;
  observed_at: string;
  source_system: string;
}

export interface CompetitorRateDiscrepancy {
  competitorId: string;
  stayDate: string;
  severity: Severity;
  sources: [{ source: string; rate: number; at: string }, { source: string; rate: number; at: string }];
  differencePct: number;
}

/**
 * Deux sources qui relèvent le même concurrent pour la même nuitée à moins de
 * maxGapHours d'écart : un écart de prix supérieur à tolerancePct (10 % par
 * défaut) est signalé. Les dimensions (durée, occupants, canal) doivent déjà
 * avoir été rendues comparables (selectComparableCompetitorRates).
 */
export function reconcileCompetitorRates(
  rows: CompetitorRateObservation[],
  options: { tolerancePct?: number; maxGapHours?: number } = {},
): CompetitorRateDiscrepancy[] {
  const tol = options.tolerancePct ?? 10, maxGapMs = (options.maxGapHours ?? 24) * 3_600_000;
  const latest = new Map<string, CompetitorRateObservation>();
  for (const r of rows) {
    if (!(r.rate_amount > 0)) continue;
    const k = `${r.competitor_id}|${r.stay_date}|${r.source_system}`;
    const p = latest.get(k);
    if (!p || Date.parse(p.observed_at) < Date.parse(r.observed_at)) latest.set(k, r);
  }
  const groups = new Map<string, CompetitorRateObservation[]>();
  for (const r of latest.values()) {
    const k = `${r.competitor_id}|${r.stay_date}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out: CompetitorRateDiscrepancy[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.source_system.localeCompare(b.source_system));
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (Math.abs(Date.parse(a.observed_at) - Date.parse(b.observed_at)) > maxGapMs) continue;
      const pct = Math.abs(a.rate_amount - b.rate_amount) / Math.min(a.rate_amount, b.rate_amount) * 100;
      if (pct <= tol) continue;
      out.push({
        competitorId: a.competitor_id, stayDate: a.stay_date, severity: pct > 3 * tol ? "high" : "medium",
        sources: [{ source: a.source_system, rate: a.rate_amount, at: a.observed_at }, { source: b.source_system, rate: b.rate_amount, at: b.observed_at }],
        differencePct: Math.round(pct * 10) / 10,
      });
    }
  }
  return out.sort((a, b) => a.stayDate.localeCompare(b.stayDate) || a.competitorId.localeCompare(b.competitorId));
}
