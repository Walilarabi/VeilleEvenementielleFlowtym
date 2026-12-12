/**
 * FLOWTYM RMS — outils de calibration à partir d'une liste de réservations avec séjours passés.
 *
 * Une liste de réservations horodatées (création, annulation, arrivée, départ) suffit à
 * reconstituer le carnet tel qu'il était à n'importe quel instant passé. On en tire, sans autre
 * source :
 * - la courbe de montée en charge de l'hôtel (occupation au carnet à J-d, nuit par nuit) ;
 * - une échelle d'écart naturelle pour le signal d'occupation ;
 * - des photos de carnet et un réalisé pour rejouer le moteur (backtest, scripts/backtest.ts).
 *
 * Limites déclarées : le no-show n'est pas observé (une réservation non annulée est comptée
 * comme séjour) ; une réservation modifiée est prise dans son état final (dates et chambres) ;
 * les réservations supprimées sans statut d'annulation sont invisibles.
 * Protocole complet : docs/RECOMMENDATION_ENGINE.md §13.
 */

const DAY_MS = 86_400_000;

export interface CalibrationBookingRow {
  reservation_key: string;
  status: string;
  booked_at?: string | null;
  cancelled_at?: string | null;
  arrival_date: string;
  departure_date: string;
  rooms_count?: number | string | null;
  room_type_code?: string | null;
}

const ms = (v: string | null | undefined): number | null => {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const roomsOf = (r: CalibrationBookingRow) => {
  const n = Number(r.rooms_count ?? 1);
  return Number.isFinite(n) && n > 0 ? n : 1;
};
const KNOWN = new Set(["confirmed", "checked_out", "cancelled"]);

function addDays(date: string, days: number): string {
  return new Date(dayMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Chambres au carnet pour une nuit, telles qu'observables à l'instant `atMs`. */
export function otbAt(rows: CalibrationBookingRow[], stayDate: string, atMs: number, roomTypeCode?: string | null): number {
  let total = 0;
  for (const r of rows) {
    if (!KNOWN.has(r.status)) continue;
    if (roomTypeCode != null && (r.room_type_code ?? null) !== roomTypeCode) continue;
    if (!(r.arrival_date <= stayDate && stayDate < r.departure_date)) continue;
    const booked = ms(r.booked_at);
    if (booked === null || booked > atMs) continue;
    const cancelled = r.status === "cancelled" ? ms(r.cancelled_at) : null;
    if (r.status === "cancelled" && (cancelled === null || cancelled <= atMs)) continue;
    total += roomsOf(r);
  }
  return total;
}

export interface PaceStat {
  leadDays: number;
  nights: number;
  meanPct: number;
  medianPct: number;
  p25Pct: number;
  p75Pct: number;
  sdPct: number;
}

export interface PaceCurveReport {
  method: "reconstructed_otb_from_reservations_v1";
  capacity: number;
  nightsFrom: string;
  nightsTo: string;
  nights: number;
  /** Occupation finale (réservations non annulées à l'arrivée ; no-show non observé). */
  finalOccupancy: Omit<PaceStat, "leadDays">;
  curve: PaceStat[];
  /** Courbe médiane, prête à copier dans pricing_v1.occupancy_pace_curve. */
  suggestedPaceCurve: Array<{ lead_days: number; expected_occupancy_pct: number }>;
  /** Proposition : 2 écarts types médians (≈ 95 % des nuits dans la plage non saturée si la dispersion est normale). */
  suggestedPaceScalePoints: number | null;
  warnings: string[];
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const r1 = (v: number) => Math.round(v * 10) / 10;

function describe(values: number[]): Omit<PaceStat, "leadDays"> {
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((s, v) => s + v, 0) / (values.length || 1);
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, values.length - 1);
  return {
    nights: values.length, meanPct: r1(mean), medianPct: r1(quantile(sorted, 0.5)),
    p25Pct: r1(quantile(sorted, 0.25)), p75Pct: r1(quantile(sorted, 0.75)), sdPct: r1(Math.sqrt(variance)),
  };
}

/**
 * Courbe de montée en charge observée : pour chaque nuit passée de [from, to] (antérieure à
 * `asOf`) et chaque délai d, occupation au carnet à minuit (UTC) J-d, rapportée à `capacity`.
 */
export function derivePaceCurve(rows: CalibrationBookingRow[], options: {
  asOf: string; from: string; to: string; capacity: number;
  leads?: number[]; weekdays?: number[]; roomTypeCode?: string | null;
}): PaceCurveReport {
  const asOfMs = ms(options.asOf);
  if (asOfMs === null || !(options.capacity > 0)) throw new Error("asOf et capacity > 0 requis");
  const leads = options.leads ?? [0, 1, 2, 3, 5, 7, 10, 14, 21, 30, 45, 60, 90, 120, 180];
  const lastNight = options.to < options.asOf.slice(0, 10) ? options.to : addDays(options.asOf.slice(0, 10), -1);
  const nights: string[] = [];
  for (let d = options.from; d <= lastNight; d = addDays(d, 1)) {
    if (options.weekdays && !options.weekdays.includes(new Date(dayMs(d)).getUTCDay())) continue;
    nights.push(d);
  }
  const pct = (rooms: number) => 100 * rooms / options.capacity;
  const finalValues = nights.map((n) => pct(otbAt(rows, n, dayMs(n) + 18 * 3_600_000, options.roomTypeCode)));
  const curve: PaceStat[] = leads.map((lead) => ({
    leadDays: lead,
    ...describe(nights.map((n) => pct(otbAt(rows, n, dayMs(n) - lead * DAY_MS, options.roomTypeCode)))),
  }));

  const warnings: string[] = [];
  if (nights.length < 90) warnings.push(`${nights.length} nuit(s) passée(s) seulement : courbe peu représentative (viser au moins 12 mois pour couvrir les saisons).`);
  const earliestBooking = rows.map((r) => ms(r.booked_at)).filter((t): t is number => t !== null).sort((a, b) => a - b)[0];
  const maxLead = leads[leads.length - 1];
  if (earliestBooking !== undefined && nights.length && earliestBooking > dayMs(nights[0]) - maxLead * DAY_MS) {
    warnings.push(`L'export ne remonte pas à J-${maxLead} des premières nuits : les délais longs sont sous-estimés (réservations antérieures absentes).`);
  }
  if (finalValues.some((v) => v > 100)) warnings.push("Des nuits dépassent la capacité : source partielle traitée comme complète, doublons ou réservations jamais honorées (voir carnet attendu).");
  warnings.push("No-show non observé : l'occupation finale est celle des réservations non annulées.");

  const sds = curve.map((c) => c.sdPct).filter((v) => v > 0).sort((a, b) => a - b);
  return {
    method: "reconstructed_otb_from_reservations_v1",
    capacity: options.capacity,
    nightsFrom: nights[0] ?? options.from,
    nightsTo: nights[nights.length - 1] ?? lastNight,
    nights: nights.length,
    finalOccupancy: describe(finalValues),
    curve,
    // Une courbe d'occupation attendue doit décroître quand le délai augmente : on impose la
    // monotonie (minimum cumulé) pour éviter qu'un creux d'échantillon crée un faux signal.
    suggestedPaceCurve: curve.reduce<Array<{ lead_days: number; expected_occupancy_pct: number }>>((acc, c) => {
      const prev = acc.length ? acc[acc.length - 1].expected_occupancy_pct : Infinity;
      acc.push({ lead_days: c.leadDays, expected_occupancy_pct: Math.min(prev, Math.min(100, c.medianPct)) });
      return acc;
    }, []),
    suggestedPaceScalePoints: sds.length ? r1(2 * quantile(sds, 0.5)) : null,
    warnings,
  };
}

/**
 * Photos quotidiennes du carnet et réalisé, au format de scripts/backtest.ts (otb.csv, actuals.csv),
 * reconstitués depuis la liste de réservations. Photo prise chaque jour à `snapshotHourUtc`.
 */
export function backtestFilesFromReservations(rows: CalibrationBookingRow[], options: {
  asOf: string; from: string; to: string; roomTypeCodes: string[]; snapshotHourUtc?: number; horizonDays?: number;
}): { otb: string; actuals: string } {
  const hour = options.snapshotHourUtc ?? 6;
  const horizon = options.horizonDays ?? 30;
  const asOfMs = ms(options.asOf)!;
  const otb: string[] = ["room_type_code,stay_date,snapshot_at,rooms_otb,revenue_otb"];
  const actuals: string[] = ["room_type_code,stay_date,rooms_sold,room_revenue"];
  for (let night = options.from; night <= options.to; night = addDays(night, 1)) {
    for (const code of options.roomTypeCodes) {
      for (let d = horizon; d >= 0; d--) {
        const at = dayMs(night) - d * DAY_MS + hour * 3_600_000;
        if (at > asOfMs) break;
        otb.push(`${code},${night},${new Date(at).toISOString()},${otbAt(rows, night, at, code)},`);
      }
      if (dayMs(night) + DAY_MS <= asOfMs) actuals.push(`${code},${night},${otbAt(rows, night, dayMs(night) + 18 * 3_600_000, code)},`);
    }
  }
  return { otb: otb.join("\n") + "\n", actuals: actuals.join("\n") + "\n" };
}
