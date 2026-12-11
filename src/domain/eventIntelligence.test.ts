/**
 * Veille événementielle : calendrier officiel, signal événementiel du moteur, propositions sourcées.
 * Cas SYNTHÉTIQUES étiquetés (« Salon fictif », « Hôtel synthétique ») : aucune donnée hôtelière réelle.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calendarContextFor, easterSunday, frenchPublicHolidays, isCalendarYearCovered, isSchoolCalendarLoadedFor,
  schoolHolidaysBetween, schoolZoneForCity,
} from "../../supabase/functions/revenue-api/_shared/frenchCalendar";
import { buildEventSignals, parseEventSignalConfig, type EventImpactInput } from "../../supabase/functions/revenue-api/_shared/eventSignal";
import { isGenerativeAiUrl, normalizeCountry, validateEventSuggestion } from "../../supabase/functions/revenue-api/_shared/eventSuggestion";
import { generateRoomTypeRecommendations, parsePricingConfig, type EngineInput } from "../../supabase/functions/revenue-api/_shared/pricingEngine";

// ---------------------------------------------------------------------------
// Calendrier officiel
// ---------------------------------------------------------------------------

test("official school holidays: zone C 2026-2027 comes from the ministry calendar, not from a shifted 2026", () => {
  const winterC = schoolHolidaysBetween("2027-02-01", "2027-03-31", "C").find((p) => p.kind === "hiver");
  assert.deepEqual([winterC?.startDate, winterC?.endDate], ["2027-02-06", "2027-02-21"]);
  // L'ancien générateur décalait 2026 d'un an et annonçait « officiel » : hiver zone C du 14/02 au 01/03/2027. Faux.
  const springC = schoolHolidaysBetween("2027-04-01", "2027-05-31", "C").find((p) => p.kind === "printemps");
  assert.deepEqual([springC?.startDate, springC?.endDate], ["2027-04-03", "2027-04-18"]);
  const winterC2026 = schoolHolidaysBetween("2026-02-01", "2026-03-31", "C").find((p) => p.kind === "hiver");
  assert.deepEqual([winterC2026?.startDate, winterC2026?.endDate], ["2026-02-21", "2026-03-08"]);
  assert.ok(winterC?.source.url.startsWith("https://"));
});

test("school years that are not published are empty, never extrapolated", () => {
  assert.equal(schoolHolidaysBetween("2029-01-01", "2029-12-31").length, 0);
  assert.equal(isSchoolCalendarLoadedFor("2028-09-15"), false);
  assert.equal(isSchoolCalendarLoadedFor("2027-11-01"), true);
  assert.equal(isCalendarYearCovered(2027), true);
  assert.equal(isCalendarYearCovered(2028), false);
  const summer2028 = schoolHolidaysBetween("2028-07-10", "2028-07-10")[0];
  assert.equal(summer2028.endDateIsEstimate, true);
});

test("public holidays are computed from Easter (Code du travail L3133-1)", () => {
  assert.equal(easterSunday(2026), "2026-04-05");
  assert.equal(easterSunday(2027), "2027-03-28");
  assert.equal(easterSunday(2028), "2028-04-16");
  const h2027 = frenchPublicHolidays(2027);
  assert.equal(h2027.length, 11);
  assert.equal(h2027.find((h) => h.name === "Ascension")?.date, "2027-05-06");
  assert.equal(h2027.find((h) => h.name === "Lundi de Pentecôte")?.date, "2027-05-17");
  assert.equal(frenchPublicHolidays(2027, { alsaceMoselle: true }).length, 13);
});

test("calendar context flags holiday, bridge and school zone, with no weight", () => {
  assert.equal(calendarContextFor("2027-05-06").publicHoliday, "Ascension");
  // Vendredi 7 mai 2027 : pont de l'Ascension ET veille du 8 mai (cas réel du calendrier 2027).
  assert.equal(calendarContextFor("2027-05-07").bridgeOrEve, "Pont de Ascension ; Veille de Victoire 1945");
  assert.equal(calendarContextFor("2027-05-05").bridgeOrEve, "Veille de Ascension");
  const ctx = calendarContextFor("2027-02-10", "C");
  assert.deepEqual(ctx.schoolHolidays.map((s) => s.label), ["Hiver"]);
  assert.equal(calendarContextFor("2027-02-25", "C").schoolHolidays.length, 0);
  assert.equal(schoolZoneForCity("Paris"), "C");
  assert.equal(schoolZoneForCity("Lyon"), "A");
  assert.equal(schoolZoneForCity("Ville inconnue"), null);
});

// ---------------------------------------------------------------------------
// Signal événementiel
// ---------------------------------------------------------------------------

const ASOF = "2026-03-10T08:00:00Z";
const salon = (over: Partial<EventImpactInput> = {}): EventImpactInput => ({
  final_rm_score: 20, start_date: "2026-03-12", end_date: "2026-03-14", occurrence_id: "occ-salon-fictif", event_id: "ev-salon-fictif",
  title: "Salon fictif", category: "salons_foires", event_status: "confirmed", date_status: "confirmed",
  reviewed_at: "2026-03-01T09:00:00Z", confidence_score: 80, distance_km: 2.4, source_count: 2, ...over,
});
const defaults = () => { const r = parseEventSignalConfig(null); if (!r.ok) throw new Error(r.error); return r.config; };

test("a minor validated event raises demand slightly; it can never push it below neutral", () => {
  const { byDate } = buildEventSignals([salon()], ["2026-03-12"], ASOF, defaults(), null);
  const night = byDate.get("2026-03-12")!;
  assert.equal(night.value, 60); // 50 + 20/2 ; avant v3.2 : 20, soit une baisse de demande
  assert.ok((night.value as number) >= 50);
  assert.match(night.reason!, /Salon fictif/);
  const events = night.detail.events as Array<{ occurrenceId: string; sourceCount: number }>;
  assert.equal(events[0].occurrenceId, "occ-salon-fictif");
  assert.equal(events[0].sourceCount, 2);
});

test("cancelled, tentative, low-confidence or validated-after-asOf events are excluded and listed", () => {
  const cfgMin = parseEventSignalConfig({ min_confidence_pct: 60 });
  assert.ok(cfgMin.ok);
  const cases: [Partial<EventImpactInput>, string][] = [
    [{ event_status: "cancelled" }, "event_cancelled"],
    [{ date_status: "tentative" }, "dates_not_confirmed"],
    [{ reviewed_at: "2026-03-11T00:00:00Z" }, "validated_after_as_of"],
    [{ confidence_score: 40 }, "confidence_below_minimum"],
    [{ final_rm_score: null }, "no_rm_score"],
  ];
  for (const [over, reason] of cases) {
    const r = buildEventSignals([salon(over)], ["2026-03-12"], ASOF, cfgMin.ok ? cfgMin.config : defaults(), null);
    assert.equal(r.byDate.get("2026-03-12")!.value, null, reason);
    assert.equal(r.excluded[0].reason, reason);
  }
});

test("impact window: eve nights need an explicit factor, the departure night can be excluded", () => {
  assert.equal(parseEventSignalConfig({ nights_before: 1 }).ok, false);
  const cfg = parseEventSignalConfig({ nights_before: 1, nights_before_factor: 0.5, include_end_night: false });
  assert.ok(cfg.ok);
  if (!cfg.ok) return;
  const dates = ["2026-03-11", "2026-03-12", "2026-03-13", "2026-03-14"];
  const { byDate } = buildEventSignals([salon({ final_rm_score: 80 })], dates, ASOF, cfg.config, null);
  assert.equal(byDate.get("2026-03-11")!.value, 70); // veille : 50 + 80 × 0,5 / 2
  assert.equal(byDate.get("2026-03-12")!.value, 90);
  assert.equal(byDate.get("2026-03-13")!.value, 90);
  assert.equal(byDate.get("2026-03-14")!.value, null); // nuit du départ exclue
});

test("absence of event is neutral only when configured and the watch was reviewed recently", () => {
  const off = buildEventSignals([], ["2026-03-20"], ASOF, defaults(), "2026-03-09T10:00:00Z").byDate.get("2026-03-20")!;
  assert.equal(off.value, null);
  assert.equal(off.missingReason, "no_validated_event");
  const cfg = parseEventSignalConfig({ absence_is_neutral: true, watch_max_age_days: 7 });
  assert.ok(cfg.ok);
  if (!cfg.ok) return;
  const fresh = buildEventSignals([], ["2026-03-20"], ASOF, cfg.config, "2026-03-09T10:00:00Z").byDate.get("2026-03-20")!;
  assert.equal(fresh.value, 50);
  const stale = buildEventSignals([], ["2026-03-20"], ASOF, cfg.config, "2026-02-01T10:00:00Z").byDate.get("2026-03-20")!;
  assert.equal(stale.value, null);
  assert.equal(stale.missingReason, "event_watch_stale");
  const never = buildEventSignals([], ["2026-03-20"], ASOF, cfg.config, null).byDate.get("2026-03-20")!;
  assert.equal(never.missingReason, "event_watch_stale");
});

// ---------------------------------------------------------------------------
// Intégration moteur (hôtel synthétique)
// ---------------------------------------------------------------------------

const engineCfg = {
  base_rate_plan_code: "BAR",
  weights: { occupancy: 0, pickup: 0, event: 30, compset: 70, market_demand: 0 },
  thresholds: { normal: 40, high: 65, exceptional: 85 },
  rate_adjustments_pct: { low: -5, normal: 0, high: 5, exceptional: 10 },
  max_observation_age_hours: 48, max_inventory_age_hours: 48, max_pickup_snapshot_age_hours: 36,
  minimum_sources: 1, minimum_weight_coverage_pct: 50,
  compset_los: 1, compset_pos: 1, minimum_compset_hotels: 3, compset_gap_scale_pct: 20,
  compset_room_type: "standard", compset_rate_plan: "bar", compset_channel: "brand",
};
const STD = { id: "rt-std", code: "STD", name: "Standard (synthétique)", rooms_count: 30 };
function engineInput(over: Partial<EngineInput> = {}): EngineInput {
  return {
    asOf: ASOF, dates: ["2026-03-12"], currency: "EUR", hotelRoomCount: 30, roomTypes: [STD],
    ratePlan: { id: "rp-bar", code: "BAR", name: "BAR" },
    rateObservations: [{ room_type_id: STD.id, stay_date: "2026-03-12", snapshot_at: "2026-03-10T06:00:00Z", rate_amount: 100, availability_status: "available", source_status: "imported" }],
    inventorySnapshots: [], reservationSnapshots: [],
    competitorRates: ["c1", "c2", "c3"].map((id) => ({ stay_date: "2026-03-12", competitor_id: id, rate_amount: 100, observed_at: "2026-03-10T05:00:00Z", source_status: "imported" })),
    marketObservations: [], eventImpacts: [], allowedSourceStatuses: ["live", "imported"],
    calendar: { country: "FR", schoolZone: "C" },
    ...over,
  };
}
const parsed = parsePricingConfig(engineCfg, { floor: 60, ceiling: 600, maxChangePct: 15 });

test("engine: a weak validated event no longer lowers the demand score (regression v3.1)", () => {
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const withEvent = generateRoomTypeRecommendations(engineInput({ eventImpacts: [salon({ final_rm_score: 10 })] }), parsed.config)[0];
  assert.equal(withEvent.status, "recommendation");
  if (withEvent.status !== "recommendation") return;
  // Concurrence au même prix (signal 50) + événement faible : score ≥ 50. En v3.1 : (70×50 + 30×10)/100 = 38 → baisse proposée.
  assert.ok((withEvent.decision.score as number) >= 50);
  assert.notEqual(withEvent.decision.demandLevel, "faible");
  assert.equal(withEvent.signals.event.value, 55);
  assert.ok(withEvent.signals.event.contributionPoints !== null);
  assert.equal((withEvent.evidence.calendarContext as { weight: number }).weight, 0);
});

test("engine: an event validated after asOf is invisible to a replay (no look-ahead)", () => {
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const cell = generateRoomTypeRecommendations(engineInput({ eventImpacts: [salon({ final_rm_score: 95, reviewed_at: "2026-03-11T00:00:00Z" })] }), parsed.config)[0];
  if (cell.status !== "recommendation") throw new Error("expected recommendation");
  assert.equal(cell.signals.event.value, null);
  assert.equal((cell.evidence.eventsExcluded as Array<{ reason: string }>)[0].reason, "validated_after_as_of");
});

test("engine: invalid event_signal configuration blocks generation instead of defaulting", () => {
  const r = parsePricingConfig({ ...engineCfg, event_signal: { nights_before: 2 } }, { floor: 60, ceiling: 600, maxChangePct: 15 });
  assert.equal(r.ok, false);
});

// ---------------------------------------------------------------------------
// Propositions sourcées
// ---------------------------------------------------------------------------

const NOW = "2026-12-11T12:00:00Z";
const proposal = (over: Record<string, unknown> = {}) => ({
  title: "Salon fictif de démonstration", category: "salons_foires", city: "Paris", country_code: "France",
  start_date: "2027-03-15", end_date: "2027-03-18", status: "confirmed", expected_attendance: 12000,
  venue: { name: "Lieu fictif", venue_type: "parc_expositions", latitude: 48.83, longitude: 2.29, capacity: 20000 },
  evidence: [{ source_name: "Organisateur fictif", source_url: "https://organisateur.example.org/salon", evidence_type: "official_organizer", verified_at: "2026-12-10T09:00:00Z" }],
  ...over,
});

test("a sourced proposal is accepted with a documented trust scale", () => {
  const r = validateEventSuggestion(proposal(), NOW);
  assert.ok(r.ok, r.ok ? "" : r.errors.join("; "));
  if (!r.ok) return;
  assert.equal(r.value.country_code, "FR");
  assert.equal(r.value.evidence[0].trust_score, 90);
  assert.equal(r.value.dates_confirmed, true);
});

test("a generative-AI answer is never accepted as a source", () => {
  assert.equal(isGenerativeAiUrl("https://gemini.google.com/app/abc"), true);
  assert.equal(isGenerativeAiUrl("https://www.perplexity.ai/search/x"), true);
  const r = validateEventSuggestion(proposal({ evidence: [{ source_name: "Gemini", source_url: "https://gemini.google.com/share/xyz", evidence_type: "press", verified_at: "2026-12-10T09:00:00Z" }] }), NOW);
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.errors.some((e) => e.includes("assistant génératif")));
});

test("'confirmed' needs an organiser or venue source; no coordinates, no proposal; future verification refused", () => {
  const pressOnly = validateEventSuggestion(proposal({ evidence: [{ source_name: "Presse fictive", source_url: "https://presse.example.org/a", evidence_type: "press", verified_at: "2026-12-10T09:00:00Z" }] }), NOW);
  assert.equal(pressOnly.ok, false);
  assert.ok(validateEventSuggestion(proposal({ status: "probable", evidence: [{ source_name: "Presse fictive", source_url: "https://presse.example.org/a", evidence_type: "press", verified_at: "2026-12-10T09:00:00Z" }] }), NOW).ok);
  assert.equal(validateEventSuggestion(proposal({ venue: { name: "Lieu fictif", venue_type: "arena" } }), NOW).ok, false);
  assert.equal(validateEventSuggestion(proposal({ evidence: [{ source_name: "Org", source_url: "https://o.example.org", evidence_type: "official_organizer", verified_at: "2027-01-01T00:00:00Z" }] }), NOW).ok, false);
  assert.equal(validateEventSuggestion(proposal({ evidence: [] }), NOW).ok, false);
  assert.equal(validateEventSuggestion(proposal({ category: "vacances_scolaires" }), NOW).ok, false);
  assert.equal(validateEventSuggestion(proposal({ evidence: [{ source_name: "Org", source_url: "http://o.example.org", evidence_type: "official_organizer", verified_at: "2026-12-10T09:00:00Z" }] }), NOW).ok, false);
  assert.equal(normalizeCountry("fr"), "FR");
});

// ---------------------------------------------------------------------------
// Tension de marché (Analyse du marché)
// ---------------------------------------------------------------------------

import { calculateDateDemand, getMonthMarketGrid, type HotelBook } from "../utils/marketDemand";
import type { EventItem } from "../types";

const marker = (over: Partial<EventItem>): EventItem => ({
  id: "x", title: "Repère", category: "vacances_scolaires", venueId: "", venueName: "", city: "Paris", country: "FR",
  startDate: "2027-02-06", endDate: "2027-02-21", expectedAttendance: 0, internationalRatioPercent: 0, status: "confirmed",
  impactLevel: "faible", scoreBreakdown: { attendanceScore: 0, internationalScore: 0, saturationScore: 0, proximityScore: 0, compressionScore: 0, finalRMScore: 0, confidenceScore: 0 },
  sources: [], evidences: [], hotelImpacts: {}, isRecurring: true, createdAt: "", lastVerifiedAt: "", ...over,
} as EventItem);

test("tension: a hotel 85 % full with no event is 'forte' (it used to read 'faible demande')", () => {
  const book: HotelBook = new Map([["2027-02-10", { otbOccupancyPct: 85, forecastOccupancyPct: null }]]);
  const day = calculateDateDemand(2027, 1, 10, [], undefined, book);
  assert.equal(day.demandLevel, "forte");
  assert.equal(day.occupancySource, "otb");
  assert.equal(day.projectedOccupancy, 85);
});

test("tension: no book and no validated event is 'unknown', school holidays do not count, no hard-coded dates", () => {
  const day = calculateDateDemand(2027, 1, 10, [marker({})]);
  assert.equal(day.dataAvailable, false);
  assert.equal(day.eventCount, 0);
  assert.equal(day.intensity, 0);
  // L'ancienne version forçait 85 du 31/10 au 02/11/2026, quel que soit l'hôtel.
  assert.equal(calculateDateDemand(2026, 9, 31, []).intensity, 0);
  const grid = getMonthMarketGrid(2027, 1, [], undefined, null);
  assert.equal(grid.stats.unknownCount, 28);
  assert.equal(grid.stats.faibleCount, 0);
  assert.equal(grid.stats.avgOccupancy, null);
});

test("tension: forecast (floored at OTB server-side) wins over OTB, a validated event can lift a quiet night", () => {
  const book: HotelBook = new Map([["2027-03-16", { otbOccupancyPct: 40, forecastOccupancyPct: 62 }]]);
  const salonEvent = marker({ category: "salons_foires", title: "Salon fictif", startDate: "2027-03-15", endDate: "2027-03-18", scoreBreakdown: { attendanceScore: 0, internationalScore: 0, saturationScore: 0, proximityScore: 0, compressionScore: 0, finalRMScore: 83, confidenceScore: 70 } });
  const day = calculateDateDemand(2027, 2, 16, [salonEvent], undefined, book);
  assert.equal(day.occupancySource, "forecast");
  assert.equal(day.intensity, 83);
  assert.equal(day.demandLevel, "forte");
  assert.match(day.yieldStrategy, /Décisions RM/);
});
