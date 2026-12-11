/**
 * Signal événementiel du moteur tarifaire (fonction pure, déterministe).
 *
 * Un événement n'entre dans le prix que s'il est :
 * - une occurrence aux dates confirmées (`date_status = confirmed`) d'un événement non annulé ;
 * - rattaché à l'hôtel par un impact **validé par un humain** (`impact_status = validated`) ;
 * - validé au plus tard à l'instant de calcul (`reviewed_at <= asOf`) : un backtest ne lit pas le futur ;
 * - assorti d'un score RM et, si configuré, d'une couverture de preuves suffisante.
 *
 * Conversion : un événement ne peut que **pousser la demande vers le haut**. Score RM 0–100
 * ⇒ signal 50 + score / 2 (50 = neutre, 100 = événement maximal). Avant cette version, le
 * score brut était utilisé comme signal : un événement mineur (score 20) faisait **baisser**
 * le score de demande sous la neutralité, ce qui est absurde.
 *
 * Absence d'événement : inconnue par défaut (`no_validated_event`). Elle ne vaut « neutre »
 * (50) que si l'hôtel l'a explicitement paramétré ET que sa veille a été revue récemment
 * (dernière décision humaine sur un impact, plus récente que `watch_max_age_days`).
 */

export interface EventImpactInput {
  final_rm_score: number | string | null;
  start_date: string;
  end_date: string;
  occurrence_id?: string | null;
  event_id?: string | null;
  title?: string | null;
  category?: string | null;
  event_status?: string | null;
  date_status?: string | null;
  reviewed_at?: string | null;
  confidence_score?: number | string | null;
  distance_km?: number | string | null;
  source_count?: number | null;
}

export interface EventSignalConfig {
  /** Nuits avant le premier jour (arrivées la veille d'un salon ou d'un congrès). */
  nightsBefore: number;
  /** Coefficient appliqué au score sur ces nuits (obligatoire si nightsBefore > 0). */
  nightsBeforeFactor: number | null;
  /** La nuit du dernier jour (souvent jour de départ) compte-t-elle ? */
  includeEndNight: boolean;
  minConfidencePct: number;
  absenceIsNeutral: boolean;
  watchMaxAgeDays: number;
}

export const DEFAULT_EVENT_SIGNAL_CONFIG: EventSignalConfig = {
  nightsBefore: 0, nightsBeforeFactor: null, includeEndNight: true, minConfidencePct: 0, absenceIsNeutral: false, watchMaxAgeDays: 14,
};

type Json = Record<string, unknown>;

/** Lit `pricing_v1.event_signal`. Absent ⇒ comportement historique (dates de l'événement, fin incluse). */
export function parseEventSignalConfig(raw: unknown): { ok: true; config: EventSignalConfig } | { ok: false; error: string } {
  if (raw == null) return { ok: true, config: { ...DEFAULT_EVENT_SIGNAL_CONFIG } };
  if (typeof raw !== "object") return { ok: false, error: "event_signal doit être un objet" };
  const c = raw as Json;
  const n = (v: unknown, d: number) => (v == null ? d : Number(v));
  const nightsBefore = n(c.nights_before, 0);
  const factor = c.nights_before_factor == null ? null : Number(c.nights_before_factor);
  const minConfidencePct = n(c.min_confidence_pct, 0);
  const watchMaxAgeDays = n(c.watch_max_age_days, 14);
  if (!Number.isInteger(nightsBefore) || nightsBefore < 0 || nightsBefore > 3) return { ok: false, error: "event_signal.nights_before : entier de 0 à 3" };
  if (nightsBefore > 0 && !(factor !== null && factor > 0 && factor <= 1)) {
    return { ok: false, error: "event_signal.nights_before_factor (0 < f ≤ 1) obligatoire quand nights_before > 0 : aucun coefficient n'est inventé" };
  }
  if (c.include_end_night != null && typeof c.include_end_night !== "boolean") return { ok: false, error: "event_signal.include_end_night : true ou false" };
  if (c.absence_is_neutral != null && typeof c.absence_is_neutral !== "boolean") return { ok: false, error: "event_signal.absence_is_neutral : true ou false" };
  if (!(minConfidencePct >= 0 && minConfidencePct <= 100)) return { ok: false, error: "event_signal.min_confidence_pct : 0 à 100" };
  if (!(Number.isInteger(watchMaxAgeDays) && watchMaxAgeDays >= 1 && watchMaxAgeDays <= 90)) return { ok: false, error: "event_signal.watch_max_age_days : entier de 1 à 90" };
  return {
    ok: true,
    config: {
      nightsBefore, nightsBeforeFactor: factor, includeEndNight: c.include_end_night !== false,
      minConfidencePct, absenceIsNeutral: c.absence_is_neutral === true, watchMaxAgeDays,
    },
  };
}

export type EventExclusionReason =
  | "no_rm_score" | "event_cancelled" | "dates_not_confirmed" | "validated_after_as_of" | "confidence_below_minimum";

export interface EventContribution {
  occurrenceId: string | null;
  eventId: string | null;
  title: string | null;
  category: string | null;
  rmScore: number;
  phase: "before" | "during" | "end";
  factor: number;
  /** Signal obtenu pour cet événement sur cette nuit (50 = neutre). */
  signal: number;
  confidencePct: number | null;
  distanceKm: number | null;
  sourceCount: number | null;
  reviewedAt: string | null;
}

export interface EventNightSignal {
  value: number | null;
  missingReason: "no_validated_event" | "event_watch_stale" | null;
  detail: Record<string, unknown>;
  reason: string | null;
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(date + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
}

function clamp(v: number, lo: number, hi: number) { return Math.min(hi, Math.max(lo, v)); }
function round1(v: number) { return Math.round(v * 10) / 10; }

export function eventExclusion(impact: EventImpactInput, asOf: string, cfg: EventSignalConfig): EventExclusionReason | null {
  if (toNum(impact.final_rm_score) === null) return "no_rm_score";
  if (impact.event_status === "cancelled") return "event_cancelled";
  if (impact.date_status != null && impact.date_status !== "confirmed") return "dates_not_confirmed";
  if (impact.reviewed_at && Date.parse(impact.reviewed_at) > Date.parse(asOf)) return "validated_after_as_of";
  const conf = toNum(impact.confidence_score);
  if (cfg.minConfidencePct > 0 && (conf === null || conf < cfg.minConfidencePct)) return "confidence_below_minimum";
  return null;
}

/** Nuits concernées par un événement et coefficient de chaque nuit. */
export function eventNights(impact: EventImpactInput, cfg: EventSignalConfig): { date: string; phase: EventContribution["phase"]; factor: number }[] {
  const out: { date: string; phase: EventContribution["phase"]; factor: number }[] = [];
  for (let i = cfg.nightsBefore; i >= 1; i--) out.push({ date: addDays(impact.start_date, -i), phase: "before", factor: cfg.nightsBeforeFactor ?? 0 });
  for (let d = impact.start_date; d <= impact.end_date; d = addDays(d, 1)) {
    const isEnd = d === impact.end_date && impact.end_date !== impact.start_date;
    if (isEnd && !cfg.includeEndNight) break;
    out.push({ date: d, phase: isEnd ? "end" : "during", factor: 1 });
  }
  return out;
}

export function buildEventSignals(
  impacts: EventImpactInput[],
  dates: string[],
  asOf: string,
  cfg: EventSignalConfig,
  watchReviewedAt: string | null,
): { byDate: Map<string, EventNightSignal>; excluded: { occurrenceId: string | null; title: string | null; reason: EventExclusionReason }[] } {
  const wanted = new Set(dates);
  const contributions = new Map<string, EventContribution[]>();
  const excluded: { occurrenceId: string | null; title: string | null; reason: EventExclusionReason }[] = [];
  for (const impact of impacts) {
    const reason = eventExclusion(impact, asOf, cfg);
    if (reason) { excluded.push({ occurrenceId: impact.occurrence_id ?? null, title: impact.title ?? null, reason }); continue; }
    const score = clamp(toNum(impact.final_rm_score) as number, 0, 100);
    for (const night of eventNights(impact, cfg)) {
      if (!wanted.has(night.date)) continue;
      const list = contributions.get(night.date) ?? [];
      list.push({
        occurrenceId: impact.occurrence_id ?? null, eventId: impact.event_id ?? null, title: impact.title ?? null,
        category: impact.category ?? null, rmScore: score, phase: night.phase, factor: night.factor,
        signal: round1(50 + (score * night.factor) / 2), confidencePct: toNum(impact.confidence_score),
        distanceKm: toNum(impact.distance_km), sourceCount: impact.source_count ?? null, reviewedAt: impact.reviewed_at ?? null,
      });
      contributions.set(night.date, list);
    }
  }

  const asOfMs = Date.parse(asOf);
  const watchAgeDays = watchReviewedAt ? (asOfMs - Date.parse(watchReviewedAt)) / 86400000 : null;
  const watchFresh = watchAgeDays !== null && watchAgeDays >= 0 && watchAgeDays <= cfg.watchMaxAgeDays;

  const byDate = new Map<string, EventNightSignal>();
  for (const date of dates) {
    const list = (contributions.get(date) ?? []).sort((a, b) => b.signal - a.signal || String(a.occurrenceId).localeCompare(String(b.occurrenceId)));
    if (list.length) {
      const top = list[0];
      byDate.set(date, {
        value: top.signal,
        missingReason: null,
        detail: {
          method: "max_validated_event", mapping: "50 + score_rm × coefficient / 2 (un événement ne fait jamais baisser la demande)",
          combinedBy: "max", concurrentEvents: list.length, events: list,
        },
        reason: `Événement validé « ${top.title ?? "sans titre"} » : score RM ${top.rmScore}/100` +
          (top.phase === "before" ? ` (veille, coefficient ${top.factor})` : top.phase === "end" ? " (nuit du dernier jour)" : "") +
          `, signal ${top.signal}/100` + (list.length > 1 ? ` ; ${list.length} événements simultanés, le plus fort retenu` : ""),
      });
    } else if (cfg.absenceIsNeutral && watchFresh) {
      byDate.set(date, {
        value: 50, missingReason: null,
        detail: { method: "absence_reviewed_watch", watchReviewedAt, watchAgeDays: round1(watchAgeDays as number) },
        reason: `Aucun événement validé ; veille revue le ${String(watchReviewedAt).slice(0, 10)} : signal neutre`,
      });
    } else {
      byDate.set(date, {
        value: null,
        missingReason: cfg.absenceIsNeutral ? "event_watch_stale" : "no_validated_event",
        detail: cfg.absenceIsNeutral ? { watchReviewedAt, watchMaxAgeDays: cfg.watchMaxAgeDays } : {},
        reason: null,
      });
    }
  }
  return { byDate, excluded };
}
