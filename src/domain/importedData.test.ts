// Tests de la lecture des données importées par le moteur et le référentiel KPI.
// JEU ENTIÈREMENT SYNTHÉTIQUE : hôtel fictif, réservations et tarifs inventés pour les tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COMPLETE_RESERVATION_SOURCES, buildReservationSourceReport, chooseReferenceSource, compareWithBudget,
  currentBudgetTargets, deriveReservationSnapshots, selectComparableCompetitorRates, selectMarketDemandObservations,
  selectReservationSnapshotOrigin, summarizeReservationPerformance, summarizeRealisedHistory, buildDailyActuals,
  type BudgetTargetRow, type CompetitorObservationRow, type ReservationEventRow,
} from "../../supabase/functions/revenue-api/_shared/importedData";
import {
  generateRoomTypeRecommendations, parsePricingConfig, type CellRecommendation, type EngineInput,
} from "../../supabase/functions/revenue-api/_shared/pricingEngine";
import { SOURCE_SYSTEMS } from "./ingestion/datasets";

const ASOF = "2026-03-10T08:00:00Z";
const E_OLD = "2026-03-03T07:00:00Z"; // export J-7
const E_NEW = "2026-03-10T07:00:00Z"; // export du jour
const STD = { id: "rt-std", code: "STD", name: "Standard", rooms_count: 20 };
const SUI = { id: "rt-sui", code: "SUI", name: "Suite", rooms_count: 5 };

let seq = 0;
function res(over: Partial<ReservationEventRow> & { key?: string }): ReservationEventRow {
  const key = over.key ?? `R${++seq}`;
  return {
    source_system: "topsys", reservation_key: key, external_reservation_id: key, channel_reference: null,
    status: "confirmed", booked_at: "2026-02-01T10:00:00Z", arrival_date: "2026-03-12", departure_date: "2026-03-13",
    rooms_count: 1, room_type_id: STD.id, room_revenue: 100, revenue_basis: "net_of_tax", currency: "EUR",
    observed_at: E_NEW, ...over,
  };
}

const deriveOpts = (over: Record<string, unknown> = {}) => ({
  asOf: ASOF, referenceSource: "topsys", dates: ["2026-03-11", "2026-03-12", "2026-03-13"],
  roomTypeIds: [STD.id, SUI.id], hotelCurrency: "EUR", ...over,
});

test("the PMS is the reference; channel managers alone are partial; two PMS need configuration", () => {
  const pms = res({}), dedge = res({ source_system: "dedge" });
  assert.deepEqual(chooseReferenceSource([pms, dedge], ASOF, null), { referenceSource: "topsys", status: "single_pms_source" });
  assert.equal(chooseReferenceSource([dedge], ASOF, null).status, "partial_sources_only");
  assert.equal(chooseReferenceSource([pms, res({ source_system: "mews" })], ASOF, null).status, "several_pms_sources_configure_reference");
  assert.deepEqual(chooseReferenceSource([pms, res({ source_system: "mews" })], ASOF, "mews"), { referenceSource: "mews", status: "configured" });
  assert.equal(chooseReferenceSource([], ASOF, null).status, "no_reservation_data");
  // Une source vue seulement après asOf n'existe pas encore à asOf.
  assert.equal(chooseReferenceSource([res({ observed_at: "2026-03-11T00:00:00Z" })], ASOF, null).status, "no_reservation_data");
});

test("complete-source list matches the PMS family of the import screen", () => {
  const pmsIds = SOURCE_SYSTEMS.filter((s) => s.family === "pms").map((s) => s.id).sort();
  assert.deepEqual([...COMPLETE_RESERVATION_SOURCES].sort(), pmsIds);
});

test("OTB is rebuilt per export; zero only inside the export coverage; future exports are ignored", () => {
  const events = [
    res({ key: "A", observed_at: E_OLD }),
    res({ key: "A" }),                                              // même réservation, revue au dernier export
    res({ key: "B", booked_at: "2026-03-05T09:00:00Z" }),           // réservée entre les deux exports
    res({ key: "C", observed_at: "2026-03-11T00:00:00Z" }),         // export postérieur à asOf : invisible
  ];
  const out = deriveReservationSnapshots(events, deriveOpts());
  const row = (rt: string | null, d: string, at: string) =>
    out.rows.find((r) => r.room_type_id === rt && r.stay_date === d && Date.parse(r.snapshot_at) === Date.parse(at));
  assert.equal(row(STD.id, "2026-03-12", E_NEW)?.rooms_otb, 2);
  assert.equal(row(STD.id, "2026-03-12", E_OLD)?.rooms_otb, 1);
  assert.equal(row(SUI.id, "2026-03-12", E_NEW)?.rooms_otb, 0, "zéro observé : date couverte par l'export");
  assert.equal(row(null, "2026-03-12", E_NEW)?.rooms_otb, 2);
  assert.equal(row(STD.id, "2026-03-11", E_NEW), undefined, "hors couverture : inconnu, aucune ligne");
  assert.equal(row(STD.id, "2026-03-13", E_NEW), undefined, "le jour du départ n'est pas une nuitée");
  assert.deepEqual(out.exportsUsed, [new Date(E_OLD).toISOString(), new Date(E_NEW).toISOString()]);
  assert.ok(out.rows.every((r) => r.source_system === "topsys" && r.origin === "reservation_events"));
});

test("a later cancellation removes the stay; an older file imported late does not resurrect it", () => {
  const events = [
    res({ key: "A", observed_at: E_OLD }),
    res({ key: "A", status: "cancelled", cancelled_at: "2026-03-08T00:00:00Z" }),
    res({ key: "B" }),
  ];
  const out = deriveReservationSnapshots(events, deriveOpts());
  const latest = out.rows.find((r) => r.room_type_id === STD.id && r.stay_date === "2026-03-12" && Date.parse(r.snapshot_at) === Date.parse(E_NEW));
  assert.equal(latest?.rooms_otb, 1);
});

test("unknown room type keeps the hotel total and drops the room-type split for that night", () => {
  const out = deriveReservationSnapshots([res({}), res({ room_type_id: null })], deriveOpts());
  const at12 = out.rows.filter((r) => r.stay_date === "2026-03-12");
  assert.deepEqual(at12.map((r) => [r.room_type_id, r.rooms_otb]), [[null, 2]]);
  assert.deepEqual(out.datesWithUnmappedRoomType, ["2026-03-12"]);
});

test("revenue is split across nights and stays unknown unless declared net of tax in hotel currency", () => {
  const twoNights = res({ arrival_date: "2026-03-11", departure_date: "2026-03-13", room_revenue: 300 });
  const out = deriveReservationSnapshots([twoNights], deriveOpts());
  assert.equal(out.rows.find((r) => r.room_type_id === STD.id && r.stay_date === "2026-03-11")?.booked_revenue, 150);
  const gross = deriveReservationSnapshots([res({ revenue_basis: "gross" })], deriveOpts());
  assert.equal(gross.rows.find((r) => r.room_type_id === STD.id)?.booked_revenue, null);
  const usd = deriveReservationSnapshots([res({ currency: "USD" })], deriveOpts());
  assert.equal(usd.rows.find((r) => r.room_type_id === STD.id)?.booked_revenue, null);
});

test("a reservation seen by the PMS and by D-EDGE is counted once; D-EDGE-only stays are reported, never added", () => {
  const events = [
    res({ key: "PMS-1", channel_reference: "BK-77" }),
    res({ key: "DE-9", source_system: "dedge", external_reservation_id: "BK-77" }),    // même séjour
    res({ key: "DE-10", source_system: "dedge", external_reservation_id: "BK-78" }),   // absent du PMS
    res({ key: "1", source_system: "dedge", external_reservation_id: "PMS-1" }),       // numéro interne : jamais comparé
  ];
  const report = buildReservationSourceReport(events, ASOF, null);
  assert.equal(report.referenceSource, "topsys");
  assert.equal(report.partialMatched, 1);
  assert.equal(report.partialUnmatched, 2);
  const otb = deriveReservationSnapshots(events, deriveOpts()).rows.find((r) => r.room_type_id === null && r.stay_date === "2026-03-12");
  assert.equal(otb?.rooms_otb, 1);
  assert.deepEqual(report.sources.map((s) => [s.sourceSystem, s.scope]), [["dedge", "partial"], ["topsys", "complete"]]);
});

test("a partial source alone yields no performance and no budget comparison", () => {
  const events = [res({ source_system: "dedge" })];
  const perf = summarizeReservationPerformance(events, { asOf: ASOF, startDate: "2026-03-12", endDate: "2026-03-12", configuredReference: null, hotelRoomCount: 25, hotelCurrency: "EUR" });
  assert.equal(perf.partial, true);
  assert.equal(perf.period, null);
  assert.equal(perf.referenceStatus, "partial_sources_only");
  const noRealised = summarizeRealisedHistory([], { asOf: ASOF, startDate: "2026-03-12", endDate: "2026-03-12" });
  assert.deepEqual(compareWithBudget(buildDailyActuals(noRealised, perf, 25), [budget("day", "2026-03-12", { rooms_sold_target: 10 })], ASOF), []);
});

test("booking KPIs come from the KPI referential: cancellation rate, ALOS, weighted lead time", () => {
  const events = [
    res({ arrival_date: "2026-03-12", departure_date: "2026-03-14", booked_at: "2026-03-02T00:00:00Z", room_revenue: 240 }), // 2 nuits, délai 10 j
    res({ rooms_count: 2, booked_at: "2026-03-10T00:00:00Z", room_revenue: 180 }),                                            // 2 chambres × 1 nuit, délai 2 j
    res({ status: "cancelled", cancelled_at: "2026-03-09T00:00:00Z" }),                                                       // 1 nuit annulée
    res({ status: "tentative" }),
  ];
  const perf = summarizeReservationPerformance(events, { asOf: ASOF, startDate: "2026-03-12", endDate: "2026-03-13", configuredReference: null, hotelRoomCount: 25, hotelCurrency: "EUR" });
  assert.equal(perf.partial, false);
  const p = perf.period!;
  assert.equal(p.roomNightsOtb, 4);              // 12 : 1 + 2 ; 13 : 1
  assert.equal(p.roomRevenueNet, 420);
  assert.equal(p.adr, 105);
  assert.equal(p.occupancyPct, 8);               // 4 / (25 × 2)
  assert.equal(p.alosNights, 4 / 3);             // séjours : 1 × 2 nuits + 2 × 1 nuit
  assert.equal(p.cancellationRatePct, 20);       // 1 / (4 + 1)
  assert.equal(p.leadTimeDays, (10 * 2 + 2 * 2) / 4);
  assert.equal(perf.daily[0].tentativeRoomNights, 1);
  const missingBookedAt = summarizeReservationPerformance([res({ booked_at: null })], { asOf: ASOF, startDate: "2026-03-12", endDate: "2026-03-12", configuredReference: null, hotelRoomCount: 25, hotelCurrency: "EUR" });
  assert.equal(missingBookedAt.period!.leadTimeDays, null);
  assert.equal(missingBookedAt.period!.leadTimeMissingReason, "booked_at_missing");
});

function budget(granularity: "day" | "month", period: string, values: Partial<BudgetTargetRow>, createdAt = "2026-01-01T00:00:00Z"): BudgetTargetRow {
  return { granularity, period_start: period, rooms_sold_target: null, occupancy_target_pct: null, adr_target: null, room_revenue_target: null, source_system: "spreadsheet", created_at: createdAt, ...values };
}

test("budget: latest version wins, day targets compare per day, month targets only on a full month and are never split", () => {
  assert.equal(currentBudgetTargets([budget("day", "2026-03-12", { rooms_sold_target: 5 }), budget("day", "2026-03-12", { rooms_sold_target: 8 }, "2026-02-01T00:00:00Z")], ASOF)[0].rooms_sold_target, 8);
  const perf = summarizeReservationPerformance([res({ rooms_count: 3, room_revenue: 330 })], { asOf: ASOF, startDate: "2026-03-12", endDate: "2026-03-12", configuredReference: null, hotelRoomCount: 25, hotelCurrency: "EUR" });
  const cmp = compareWithBudget(buildDailyActuals(summarizeRealisedHistory([], { asOf: ASOF, startDate: "2026-03-12", endDate: "2026-03-12" }), perf, 25), [
    budget("day", "2026-03-12", { rooms_sold_target: 4, room_revenue_target: 400, occupancy_target_pct: 20, adr_target: 100 }),
    budget("month", "2026-03-01", { rooms_sold_target: 400 }),
  ], ASOF);
  assert.equal(cmp.length, 1, "le mois n'est pas entièrement dans la période : pas de comparaison mensuelle");
  assert.equal(cmp[0].variance.roomNights, -1);
  assert.equal(cmp[0].variance.roomRevenuePct, -17.5);
  assert.equal(cmp[0].variance.occupancyPoints, -8);
  assert.equal(cmp[0].variance.adrPct, 10);
  assert.equal(cmp[0].basis, "on_the_books");
});

test("imported daily history is the realised figure for past nights, aggregated by sums, and feeds the budget", () => {
  const hist = (d: string, sold: number, rev: number | null, extra: Record<string, unknown> = {}) =>
    ({ stay_date: d, total_marketable_rooms: 25, out_of_order_rooms: 0, rooms_sold: sold, accommodation_revenue: rev, source_status: "imported", updated_at: "2026-03-01T00:00:00Z", ...extra });
  const rows = [
    hist("2026-02-01", 20, 2000),
    hist("2026-02-02", 5, 400, { out_of_order_rooms: 5 }),
    hist("2026-02-03", 10, 900, { source_status: "simulation" }),   // exclu
    hist("2026-02-04", 10, 900, { source_status: "real" }),         // statut de la table historique : admis
    hist("2026-02-05", 10, 900, { source_status: "live" }),         // statut inexistant dans cette table : ignoré
    hist("2026-03-10", 25, 2500),                                    // nuitée du jour : pas encore réalisée
  ];
  const r = summarizeRealisedHistory(rows, { asOf: ASOF, startDate: "2026-02-01", endDate: "2026-03-10" });
  assert.deepEqual(r.daily.map((d) => d.stayDate), ["2026-02-01", "2026-02-02", "2026-02-04"]);
  assert.equal(r.daily[1].availableRoomNights, 20);
  assert.equal(r.period!.adr, 3300 / 35);                  // somme puis ratio, pas moyenne d'ADR
  assert.equal(r.period!.occupancyPct, 35 / 70 * 100);
  assert.ok(r.missingDates.includes("2026-02-03"));
  assert.ok(!r.missingDates.includes("2026-03-10"));
  const unknownRevenue = summarizeRealisedHistory([hist("2026-02-01", 20, null)], { asOf: ASOF, startDate: "2026-02-01", endDate: "2026-02-01" });
  assert.equal(unknownRevenue.period!.adr, null);
  assert.equal(unknownRevenue.period!.roomRevenueNet, null);
  // Budget de février : sans réservations détaillées, le réalisé importé suffit, mais il faut le mois entier.
  const feb = Array.from({ length: 28 }, (_, i) => hist(`2026-02-${String(i + 1).padStart(2, "0")}`, 10, 1000));
  const realised = summarizeRealisedHistory(feb, { asOf: ASOF, startDate: "2026-02-01", endDate: "2026-02-28" });
  const partialBookings = summarizeReservationPerformance([], { asOf: ASOF, startDate: "2026-02-01", endDate: "2026-02-28", configuredReference: null, hotelRoomCount: 25, hotelCurrency: "EUR" });
  const cmp = compareWithBudget(buildDailyActuals(realised, partialBookings, 25), [budget("month", "2026-02-01", { rooms_sold_target: 300, adr_target: 90 })], ASOF);
  assert.equal(cmp.length, 1);
  assert.equal(cmp[0].basis, "realised");
  assert.equal(cmp[0].variance.roomNights, -20);
  assert.equal(cmp[0].actual.occupancyPct, 40);
  assert.equal(Math.round(cmp[0].variance.adrPct! * 100) / 100, 11.11);
});

const DIMS = { los: 1, pos: 2, roomType: "standard", ratePlan: "bar", channel: "brand" };
function comp(over: Partial<CompetitorObservationRow>): CompetitorObservationRow {
  return { competitor_id: "c1", competitor_name: "Hôtel fictif 1", stay_date: "2026-03-12", observed_at: "2026-03-10T05:00:00Z", source_system: "manual", rate_amount: 110, availability_status: "available", ...over };
}

test("imported competitor rates: blank dimensions accepted and counted, mismatches and non-compset hotels excluded", () => {
  const sel = selectComparableCompetitorRates([
    comp({}),
    comp({ competitor_id: "c2", los_nights: 1, guests_count: 2, room_type_label: "Standard", rate_plan_label: "BAR", channel: "Brand" }),
    comp({ competitor_id: "c3", los_nights: 2 }),
    comp({ competitor_id: null, competitor_name: "Inconnu" }),
    comp({ competitor_id: "c4", availability_status: "sold_out", rate_amount: null }),
    comp({ competitor_id: "c5", currency: "GBP" }),
  ], DIMS, "EUR");
  assert.deepEqual(sel.rows.map((r) => r.competitor_id), ["c1", "c2"]);
  assert.equal(sel.unspecifiedDimensions, 1);
  assert.deepEqual(sel.excluded, { not_available: 1, not_in_compset: 1, other_currency: 1, dimension_mismatch: 1 });
});

test("market demand given only as a qualitative level is not turned into an index", () => {
  const sel = selectMarketDemandObservations([
    { stay_date: "2026-03-12", observed_at: "2026-03-10T05:00:00Z", source_system: "manual", demand_index: 72 },
    { stay_date: "2026-03-13", observed_at: "2026-03-10T05:00:00Z", source_system: "manual", demand_index: null, demand_level: "elevee" },
  ]);
  assert.equal(sel.rows.length, 1);
  assert.equal(sel.withoutIndex, 1);
});

test("one snapshot origin per cell: reservation-derived rows replace other snapshots of the same cell only", () => {
  const imported = [
    { room_type_id: STD.id, stay_date: "2026-03-12", tag: "imported" },
    { room_type_id: null, stay_date: "2026-03-13", tag: "imported" },
  ];
  const derived = [{ room_type_id: STD.id, stay_date: "2026-03-12", tag: "derived" }];
  const sel = selectReservationSnapshotOrigin(imported, derived);
  assert.deepEqual(sel.rows.map((r) => r.tag).sort(), ["derived", "imported"]);
  assert.equal(sel.cellsFromReservations, 1);
  assert.equal(sel.cellsFromImportedSnapshots, 1);
});

// ---------------------------------------------------------------------------
// Bout en bout : réservations importées → moteur
// ---------------------------------------------------------------------------

const engineCfg = {
  base_rate_plan_code: "BAR",
  weights: { occupancy: 50, pickup: 50, event: 0, compset: 0, market_demand: 0 },
  thresholds: { normal: 40, high: 65, exceptional: 85 },
  rate_adjustments_pct: { low: -5, normal: 0, high: 5, exceptional: 10 },
  max_observation_age_hours: 48, max_inventory_age_hours: 48, max_pickup_snapshot_age_hours: 36,
  pickup_window_weights: { "24h": 0, "3d": 0, "7d": 1 },
  pickup_scale_pct_of_capacity: { "24h": 10, "3d": 20, "7d": 30 },
  minimum_sources: 1, minimum_weight_coverage_pct: 40,
};

function engineInput(reservationSnapshots: EngineInput["reservationSnapshots"]): EngineInput {
  return {
    asOf: ASOF, dates: ["2026-03-12"], currency: "EUR", hotelRoomCount: 25, roomTypes: [STD, SUI],
    ratePlan: { id: "rp-bar", code: "BAR", name: "BAR" },
    rateObservations: [STD, SUI].map((rt) => ({ room_type_id: rt.id, stay_date: "2026-03-12", snapshot_at: "2026-03-10T06:00:00Z", rate_amount: 100, availability_status: "available", source_status: "imported" })),
    inventorySnapshots: [], reservationSnapshots, competitorRates: [], marketObservations: [], eventImpacts: [],
    allowedSourceStatuses: ["live", "imported"], provenance: { test: "synthetic" },
  };
}

function cfgOf(over: Record<string, unknown> = {}) {
  const r = parsePricingConfig({ ...engineCfg, ...over }, { floor: 50, ceiling: 500, maxChangePct: 15 });
  if (!r.ok) throw new Error(r.error);
  return r.config;
}

test("imported reservations now drive occupancy and pickup, with their source in the evidence", () => {
  const events = [
    ...Array.from({ length: 10 }, (_, i) => res({ key: `old${i}`, observed_at: E_OLD })),
    ...Array.from({ length: 10 }, (_, i) => res({ key: `old${i}` })),
    ...Array.from({ length: 8 }, (_, i) => res({ key: `new${i}`, booked_at: "2026-03-06T00:00:00Z" })),
  ];
  const derived = deriveReservationSnapshots(events, deriveOpts({ dates: ["2026-03-12"] }));
  const cells = generateRoomTypeRecommendations(engineInput(derived.rows), cfgOf());
  const std = cells.find((c) => c.roomType.code === "STD") as CellRecommendation;
  assert.equal(std.occupancyPct, 90);                 // 18 / 20
  assert.equal(std.pickups["7d"], 8);
  assert.equal(std.signals.pickup.detail.pickupSources && (std.signals.pickup.detail.pickupSources as Record<string, string>)["7d"], "reservation_events_snapshot_difference");
  assert.deepEqual((std.signals.occupancy.detail.source as Record<string, unknown>).origin, "reservation_events");
  assert.deepEqual(std.evidence.reservationSnapshotOrigin, { origin: "reservation_events", sourceSystem: "topsys" });
  assert.deepEqual(std.evidence.dataProvenance, { test: "synthetic" });
  assert.equal(std.decision.demandLevel !== undefined, true);
});

test("hotel-level daily performance is used as a labelled fallback, and can be switched off", () => {
  // Performance journalière : niveau hôtel uniquement (aucune typologie), comme l'écrit la saisie manuelle.
  const hotelRows = [
    { room_type_id: null, stay_date: "2026-03-12", snapshot_at: "2026-03-10T06:00:00Z", source_status: "imported", source_system: "manual", rooms_otb: 20 },
  ];
  const cells = generateRoomTypeRecommendations(engineInput(hotelRows), cfgOf());
  const sui = cells.find((c) => c.roomType.code === "SUI") as CellRecommendation;
  assert.equal(sui.occupancyPct, 80);                 // 20 / 25 chambres de l'hôtel
  assert.equal(sui.signals.occupancy.detail.level, "hotel");
  assert.match(sui.reasons.join(" "), /hôtel entier/);
  const off = generateRoomTypeRecommendations(engineInput(hotelRows), cfgOf({ occupancy_hotel_level_fallback: false }));
  const suiOff = off.find((c) => c.roomType.code === "SUI") as CellRecommendation;
  assert.equal(suiOff.occupancyPct, null);
  assert.equal(suiOff.signals.occupancy.missingReason, "no_fresh_occupancy");
  assert.equal(parsePricingConfig({ ...engineCfg, occupancy_hotel_level_fallback: "yes" }, { floor: 50, ceiling: 500, maxChangePct: 15 }).ok, false);
});

test("a night outside every export stays unknown: no occupancy, never 0 %", () => {
  const derived = deriveReservationSnapshots([res({ arrival_date: "2026-03-20", departure_date: "2026-03-22" })], deriveOpts({ dates: ["2026-03-12"] }));
  assert.equal(derived.rows.length, 0);
  const cells = generateRoomTypeRecommendations(engineInput(derived.rows), cfgOf());
  const std = cells.find((c) => c.roomType.code === "STD") as CellRecommendation;
  assert.equal(std.occupancyPct, null);
  assert.equal(std.signals.occupancy.missingReason, "no_fresh_occupancy");
  assert.equal(std.decision.sufficient, false);
});

test("competitor rates from Lighthouse and from manual entry are merged per competitor, latest observation wins", () => {
  const cfg = cfgOf({
    weights: { occupancy: 0, pickup: 0, event: 0, compset: 100, market_demand: 0 }, minimum_sources: 1,
    compset_los: 1, compset_pos: 2, minimum_compset_hotels: 2, compset_gap_scale_pct: 20,
    compset_room_type: "standard", compset_rate_plan: "bar", compset_channel: "brand",
  });
  const lighthouse = [
    { stay_date: "2026-03-12", competitor_id: "c1", rate_amount: 90, observed_at: "2026-03-09T05:00:00Z", source_status: "imported" },
    { stay_date: "2026-03-12", competitor_id: "c2", rate_amount: 120, observed_at: "2026-03-09T05:00:00Z", source_status: "imported" },
  ];
  const manual = selectComparableCompetitorRates([comp({ competitor_id: "c1", rate_amount: 100 })], DIMS, "EUR").rows;
  const input = { ...engineInput([]), competitorRates: [...lighthouse, ...manual] };
  const std = generateRoomTypeRecommendations(input, cfg).find((c) => c.roomType.code === "STD") as CellRecommendation;
  assert.equal(std.compsetMedian, 110);               // c1 = 100 (saisie plus récente), c2 = 120
  assert.equal(std.signals.compset.detail.competitorCount, 2);
  assert.deepEqual(std.signals.compset.detail.ratesBySource, { manual: 1, lighthouse: 1 });
});

// ---------------------------------------------------------------------------
// Équivalence : carnet reconstitué des réservations = carnet compté directement.
// Jeu synthétique pseudo-aléatoire à graine fixe ; doublons D-EDGE ajoutés.
// ---------------------------------------------------------------------------

function lcg(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test("synthetic property: engine decisions are identical from reservations or from direct counts, and D-EDGE duplicates change nothing", () => {
  const rand = lcg(42);
  const exportsAt = ["2026-03-03T07:00:00Z", "2026-03-07T07:00:00Z", "2026-03-09T07:00:00Z", "2026-03-10T07:00:00Z"];
  const dates = ["2026-03-12", "2026-03-13", "2026-03-14", "2026-03-15"];
  const events: ReservationEventRow[] = [];
  for (let i = 0; i < 60; i++) {
    const firstSeen = Math.floor(rand() * exportsAt.length);
    const cancelAt = rand() < 0.2 ? firstSeen + 1 + Math.floor(rand() * (exportsAt.length - firstSeen)) : Infinity;
    const arrivalIdx = Math.floor(rand() * dates.length);
    const nights = 1 + Math.floor(rand() * 2);
    const roomType = rand() < 0.75 ? STD.id : SUI.id;
    const departure = new Date(Date.parse(`${dates[arrivalIdx]}T00:00:00Z`) + nights * 86_400_000).toISOString().slice(0, 10);
    for (let e = firstSeen; e < exportsAt.length; e++) {
      const status = e >= cancelAt ? "cancelled" : "confirmed";
      events.push(res({ key: `S${i}`, channel_reference: `OTA-${i}`, arrival_date: dates[arrivalIdx], departure_date: departure, room_type_id: roomType, status, observed_at: exportsAt[e] }));
    }
  }
  // Couverture identique pour chaque export : une réservation « témoin » qui couvre toute la période, jamais annulée.
  for (const at of exportsAt) events.push(res({ key: "COVER", room_type_id: STD.id, arrival_date: "2026-03-12", departure_date: "2026-03-16", observed_at: at }));

  // Comptage direct, indépendant du module testé.
  const direct: EngineInput["reservationSnapshots"] = [];
  for (const at of exportsAt) {
    const latest = new Map<string, ReservationEventRow>();
    for (const e of events) if (e.observed_at <= at) latest.set(e.reservation_key, e);
    for (const rt of [STD.id, SUI.id]) {
      for (const d of dates) {
        let n = 0;
        for (const e of latest.values()) if (e.status === "confirmed" && e.room_type_id === rt && e.arrival_date <= d && d < e.departure_date) n++;
        direct.push({ room_type_id: rt, stay_date: d, snapshot_at: at, source_status: "imported", rooms_otb: n });
      }
    }
  }

  const cfg = cfgOf({ pickup_window_weights: { "24h": 1, "3d": 1, "7d": 1 } });
  const run = (rows: EngineInput["reservationSnapshots"]) =>
    generateRoomTypeRecommendations({ ...engineInput(rows), dates }, cfg).map((c) => c.status === "recommendation"
      ? [c.stayDate, c.roomType.code, c.occupancyPct, c.pickups["24h"], c.pickups["3d"], c.pickups["7d"], c.decision.suggestedBar]
      : [c.stayDate, c.roomType.code, c.status]);

  const derived = deriveReservationSnapshots(events, deriveOpts({ dates, sinceIso: "2026-03-02T00:00:00Z" }));
  const fromReservations = run(derived.rows.filter((r) => r.room_type_id !== null));
  assert.deepEqual(fromReservations, run(direct));
  assert.ok(fromReservations.some((r) => typeof r[3] === "number" && r[3] !== 0), "le jeu doit produire du pickup non nul");
  assert.ok(fromReservations.some((r) => typeof r[5] === "number" && r[5] !== 0));

  // Les mêmes séjours vus aussi par D-EDGE : rapprochés, jamais additionnés.
  const withDedge = [...events, ...events.filter((e, i) => i % 2 === 0 && e.reservation_key !== "COVER").map((e) => ({ ...e, source_system: "dedge", reservation_key: `DE-${e.reservation_key}`, external_reservation_id: e.channel_reference ?? "x" }))];
  const derivedDup = deriveReservationSnapshots(withDedge, deriveOpts({ dates, sinceIso: "2026-03-02T00:00:00Z" }));
  assert.deepEqual(run(derivedDup.rows.filter((r) => r.room_type_id !== null)), fromReservations);
  const report = buildReservationSourceReport(withDedge, ASOF, null);
  assert.equal(report.partialUnmatched, 0);
  assert.ok(report.partialMatched > 0);
});

test("nights with more rooms on the books than the hotel has are flagged, and occupancy stays unknown", () => {
  // Cas réel (export D-EDGE du 11/12/2026, configuré comme source de référence) : 207 chambres une nuit pour 45.
  const events = [res({ rooms_count: 30 }), res({ key: "2", rooms_count: 20 }), res({ key: "3", arrival_date: "2026-03-13", departure_date: "2026-03-14", rooms_count: 5 })];
  const perf = summarizeReservationPerformance(events, { asOf: ASOF, startDate: "2026-03-12", endDate: "2026-03-13", configuredReference: null, hotelRoomCount: 25, hotelCurrency: "EUR" });
  const [d12, d13] = perf.daily;
  assert.equal(d12.roomNightsOtb, 50);
  assert.equal(d12.exceedsCapacity, true);
  assert.equal(d12.occupancyPct, null);
  assert.equal(d13.exceedsCapacity, false);
  assert.equal(d13.occupancyPct, 20);
  assert.equal(perf.period!.nightsOverCapacity, 1);
  assert.equal(perf.period!.occupancyPct, null);
});
